// pccd — the Precision Clock bridge daemon.  (macOS + Linux)
//
// Owns the Mk IV's serial port ONCE and fans it out, so the port is never fought over again:
//
//   [Mk IV] ── USB CDC ── pccd ──┬── chrony SOCK refclock   → disciplines this machine; chrony
//                                │                            then serves NTP to the whole LAN
//                                ├── WebSocket @ localhost  → the PCC web app connects here
//                                │                            (raw NMEA lines both ways; multiple tabs)
//                                └── HTTP GET /health       → daemon discovery for the app
//
// Time transfer, best available per platform:
//   macOS  — SOF correlation (see experiments/sof-timing/): the firmware latches its DWT cycle
//            counter at the PPS edge AND at a USB start-of-frame, and names that frame. IOKit's
//            GetBusFrameNumberWithTime places the same frame on the host clock in hardware, so
//            the PPS instant lands on the host clock immune to USB delivery jitter
//            (~100-175 us vs ~6 ms naive).             chrony precision 1e-4.
//   Linux  — no userspace API names a SOF frame, so pccd reconstructs the anchor by SOF-clock
//            REGRESSION: the device SOF counter is locked to the host 1 ms frame clock, so
//            regressing arrival-time vs frame-number (both in $PMTXTS) recovers host-time-of-frame
//            and the delivery jitter averages out. Logs [reg] warm, [arr] cold. A constant
//            delivery bias remains (trim with -o).      chrony precision 1e-2 (improving).
//   The same fallback also covers macOS when the USB frame clock can't be opened.
//   offset(chrony) = (PPS true time = the $PMTXTS epoch second) - (host wall time of the edge).
//
// Build:  make            (clang/gcc; IOKit + CoreFoundation on macOS, no dependencies on Linux)
// Run:    ./pccd [-d /dev/...] [-p 4192] [-s /var/run/chrony.pcc.sock] [-o secs] [-n] [-v]
//           -d  serial device (default: the clock's own port, found by its USB IDs)
//           -p  HTTP/WebSocket port on 127.0.0.1 and [::1] (default 4192)
//           -s  chrony SOCK path (default /var/run/chrony.pcc.sock; skipped if absent)
//           -w  serve the PCC web app from this dir at http://localhost:<port> (same-origin bridge;
//               fixes Safari/strict-browser mixed-content block against the deployed https:// site)
//           -o  fixed offset trim in seconds, added to every sample (arrival-mode latency, e.g. 0.003)
//           -n  dry run: print offsets, never write to chrony
//           -v  verbose per-sample logging
//           -r  raw: bypass the sample prefilter (outlier gate + trimmed-mean aggregation)
//           -t  self-test (SHA-1 / handshake / prefilter vectors) and exit
//           -T  frame probe: burst-read the USB frame clock and report bracket widths (macOS)
//           --no-config-sync  do not write the clock's menu choices into config.txt on its drive
//           -h  print usage and exit
//
// chrony.conf:   refclock SOCK /var/run/chrony.pcc.sock refid PCC precision 1e-4
// (run chronyd first so it creates the socket; pccd connects when it appears.)

#if !defined(__APPLE__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE                       /* strcasestr on glibc — must precede all includes */
#endif

#ifndef PCCD_VERSION
#define PCCD_VERSION "0.12.2"               /* overridable (-DPCCD_VERSION=...) so a test build can look older */
#endif
#ifdef PCCD_GIT
#define PCCD_VERSTR PCCD_VERSION "+" PCCD_GIT      /* Makefile stamps the short git hash for traceable /health */
#else
#define PCCD_VERSTR PCCD_VERSION
#endif

#include <sys/socket.h>
#include <sys/un.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <sys/file.h>                      /* flock: one clean-up of the recordings at a time */
#include <sys/resource.h>                  /* setpriority: the gzip child runs niced; setrlimit: an answer ends */
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <arpa/inet.h>
#include <sys/time.h>
#include <termios.h>
#include <dirent.h>
#include <fcntl.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <poll.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <signal.h>
#include <stdint.h>
#include <math.h>
#include <time.h>
#include <ctype.h>
#include <limits.h>
#include <stdarg.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>                   /* _NSGetExecutablePath — locate a co-located bundled app */
#include <sys/param.h>
#include <sys/mount.h>                     /* getmntinfo: where the clock's drive is */
#endif

#ifdef __APPLE__
#include <IOKit/IOKitLib.h>
#include <IOKit/IOCFPlugIn.h>
#include <IOKit/serial/IOSerialKeys.h>
#include <IOKit/usb/IOUSBLib.h>
#include <CoreFoundation/CoreFoundation.h>
#include <mach/mach_time.h>
#endif

// ---- options -----------------------------------------------------------------------------------
static const char *opt_dev  = NULL;
static int         opt_port = 4192;
static const char *opt_sock = "/var/run/chrony.pcc.sock";
static double      opt_trim = 0.0;
static int         opt_dry  = 0;
static int         opt_verb = 0;
static int         opt_raw  = 0;
static const char *opt_webroot = NULL;   // -w: serve the PCC app from this dir (same-origin, no mixed content)
static int         opt_webroot_flag = 0; // was -w given? (an explicit webroot means a dev build — no self-update)
// Pages app-overlay: a bundled install can pull a NEWER web app straight from Pages (web-only fixes, no
// binary change) and serve it from an overlay dir in preference to the bundled app — verified, opt-in, and
// with the bundle kept intact as fallback. See web_refresh(). (These are the served side; the fetch is below.)
static char        g_weblive[4200] = {0};// active overlay app dir ("" = serve the bundled app)
static int         g_web_track = 0;      // opt-in (PCCD_WEB_TRACK): periodically pull a newer app from Pages
static pid_t       g_web_child = 0;      // pid of an in-flight background refresh worker (0 = none)
static double      g_web_next  = 0;      // next auto-check time (mono ns)
static int         g_web_manual = 0;     // a UI button asked for a refresh → broadcast the outcome when it finishes

// ---- self-update ---------------------------------------------------------------------------------
// A running tarball install can pull a newer release over itself. PCCD_PLATFORM is the release-asset tag
// (baked by dist.sh/CI: "macos-universal" / "linux-x86_64" / "linux-aarch64"); a plain `make` build
// leaves it empty, so self-update stays off. g_updatable is only set when we're a bundled tarball (not -w).
#ifndef PCCD_PLATFORM
#define PCCD_PLATFORM ""
#endif
static int    g_updatable = 0;           // set in main(): platform known AND running a bundled tarball
// What the program of a release must be signed with before anything in its archive runs (macOS; codesign's
// language for it). The rest of the archive has to match PCCD_BUNDLE, the checksum dist.sh builds into that
// program, so the signature stands for the app and the installer too.
#ifndef PCCD_SIGNED_BY
#define PCCD_SIGNED_BY "identifier \"ws.ptrl.pccd\" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists" \
  " and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"4Q6PGH5UH6\""
#endif
#ifndef PCCD_BUNDLE
#define PCCD_BUNDLE ""
#endif
static char **g_argv = NULL;             // saved argv for an execv() relaunch after a standalone update

// ---- the $PMTXTS stream is OURS to switch on -------------------------------------------------------
// chrony gets nothing unless the clock is emitting $PMTXTS, and the firmware only does that when
// `pps = on`. The config default is `pps = off`, so a freshly-booted clock streams NOTHING — and a
// browser app that politely sends `pps = off` when it disconnects would silently kill our chrony feed
// (it did: a closed tab cost 7 h of stratum-1). We own the port, so we own the switch: assert it on
// every serial open, and re-assert if the stream ever goes quiet while the port is up.
static double g_last_ppson = 0;          // when we last wrote `pps = on` (monotonic ns); pps_assert() below

// ---- daemon liveness / health state (file-scope so the /health handler can read it) --------------
static long   g_nseen=0, g_nsent=0;   // $PMTXTS parsed / usable samples (promoted from main for /health)
static long   g_ndamaged=0;           // $PMTXTS that did not arrive whole (wrong or missing checksum): not used
static double g_last_sample_mono=0;   // now_mono_ns() of the last accepted PPS sample (0 = none yet)
static double g_last_offset=0;        // last accepted offset, seconds (true - system)
static int    g_serial_open=0;        // is the serial fd currently open?
static int    g_nodev_warned=0;       // "no clock found" printed once per outage (mirrors g_chrony_warned)

// ---- monotonic time + wall mapping ---------------------------------------------------------------
// One monotonic nanosecond clock for retry timers, arrival stamps and (on macOS) the IOKit frame
// timestamps, which arrive in mach units and must share this timebase.
#ifdef __APPLE__
static double g_ns;                                     // mach ticks -> ns
static void   init_mono(void){ mach_timebase_info_data_t t; mach_timebase_info(&t); g_ns=(double)t.numer/t.denom; }
static double now_mono_ns(void){ return (double)mach_absolute_time()*g_ns; }
static uint64_t abstime_u64(AbsoluteTime t){ return ((uint64_t)t.hi<<32)|(uint32_t)t.lo; }
#else
static void   init_mono(void){}
static double now_mono_ns(void){ struct timespec ts; clock_gettime(CLOCK_MONOTONIC,&ts); return (double)ts.tv_sec*1e9+(double)ts.tv_nsec; }
#endif
// Wall-clock (CLOCK_REALTIME) time of a given monotonic-ns instant: bridge through a fresh sample
// pair. The pair is taken atomically enough (sub-us apart) that the mapping error is negligible here.
static double wall_of_mono_ns(double mono_ns){
  struct timespec ts; clock_gettime(CLOCK_REALTIME,&ts);
  double wall_now = (double)ts.tv_sec + (double)ts.tv_nsec*1e-9;
  return wall_now + (mono_ns - now_mono_ns())*1e-9;
}

// ---- which USB device is it ------------------------------------------------------------------------
// The clock's port, its drive and its frame counter are found by the USB device they belong to. Names prove
// nothing: any STM32 board has a modem port, and any disk can be called CLOCK.
#define CLOCK_VID 0x0483                     // the firmware's USB IDs (usbd_desc.c): ST's, for a composite device
#define CLOCK_PID 0x5741
typedef struct { char path[256]; long vid, pid, loc; } Port;   // a USB serial port; loc = the device's place on the bus (macOS)
#ifdef __APPLE__
static long usb_prop(io_service_t s, CFStringRef key){         // of s itself, or of the nearest device above it; -1 = none
  long v=-1; CFTypeRef p=IORegistryEntrySearchCFProperty(s,kIOServicePlane,key,kCFAllocatorDefault,kIORegistryIterateRecursively|kIORegistryIterateParents);
  if (p){ if (CFGetTypeID(p)==CFNumberGetTypeID()) CFNumberGetValue(p,kCFNumberLongType,&v); CFRelease(p); }
  return v;
}
static int serial_ports(Port *out, int max){
  io_iterator_t it; io_service_t s; int k=0;
  if (IOServiceGetMatchingServices(kIOMainPortDefault,IOServiceMatching(kIOSerialBSDServiceValue),&it)!=kIOReturnSuccess) return 0;
  while ((s=IOIteratorNext(it))){
    CFTypeRef p=IORegistryEntryCreateCFProperty(s,CFSTR(kIOCalloutDeviceKey),kCFAllocatorDefault,0);
    if (p && k<max && CFGetTypeID(p)==CFStringGetTypeID() && CFStringGetCString(p,out[k].path,sizeof out[k].path,kCFStringEncodingUTF8)){
      out[k].vid=usb_prop(s,CFSTR("idVendor")); out[k].pid=usb_prop(s,CFSTR("idProduct")); out[k].loc=usb_prop(s,CFSTR("locationID"));
      if (out[k].vid>=0) k++; }
    if (p) CFRelease(p);
    IOObjectRelease(s);
  }
  IOObjectRelease(it); return k;
}
#else
static long sys_hex(const char *dir, const char *name){
  char p[4200], b[16]=""; snprintf(p,sizeof p,"%s/%s",dir,name);
  FILE *f=fopen(p,"r"); if (!f) return -1;
  char *got=fgets(b,sizeof b,f); fclose(f); return got ? strtol(b,NULL,16) : -1;
}
static int sys_usb(const char *entry, long *vid, long *pid){   // an entry in /sys -> its place in the device tree -> the USB device above it
  char p[4096]; if (!realpath(entry,p)) return 0;
  for (char *e; (e=strrchr(p,'/')) && e>p; *e=0) if ((*vid=sys_hex(p,"idVendor"))>=0){ *pid=sys_hex(p,"idProduct"); return 1; }
  return 0;
}
static int serial_ports(Port *out, int max){
  DIR *d=opendir("/dev"); if (!d) return 0;
  struct dirent *e; int k=0;
  while (k<max && (e=readdir(d))){
    if (strncmp(e->d_name,"ttyACM",6) || strlen(e->d_name)>200) continue;
    char sys[300]; snprintf(sys,sizeof sys,"/sys/class/tty/%.200s/device",e->d_name);
    snprintf(out[k].path,sizeof out[k].path,"/dev/%.200s",e->d_name); out[k].loc=-1;
    if (sys_usb(sys,&out[k].vid,&out[k].pid)) k++; }
  closedir(d); return k;
}
#endif

// ---- USB bus frame clock --------------------------------------------------------------------------
// macOS: IOKit places a named SOF frame on the host clock in hardware (lifted from the proven
// harness). Linux: no userspace equivalent exists (usbfs has no frame-time ioctl) — stubs keep the
// call sites identical and the main loop falls back to arrival timestamping.
#ifdef __APPLE__
static IOUSBDeviceInterface500 **g_usb = NULL;
// Open the frame counter of the device at `loc`, the one the serial port belongs to: each controller counts
// on its own. A port that is not on USB (a relay) has no place on the bus; then it is the clock's, by its IDs.
static int usb_open(long loc){
  io_iterator_t it;
  if (IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching(kIOUSBDeviceClassName), &it)!=kIOReturnSuccess) return -1;
  io_service_t dev;
  while ((dev = IOIteratorNext(it))){
    int it_is = loc>=0 ? usb_prop(dev,CFSTR("locationID"))==loc : usb_prop(dev,CFSTR("idVendor"))==CLOCK_VID && usb_prop(dev,CFSTR("idProduct"))==CLOCK_PID;
    if (!it_is){ IOObjectRelease(dev); continue; }
    IOCFPlugInInterface **pi=NULL; SInt32 sc;
    if (IOCreatePlugInInterfaceForService(dev,kIOUSBDeviceUserClientTypeID,kIOCFPlugInInterfaceID,&pi,&sc)==kIOReturnSuccess && pi){
      (*pi)->QueryInterface(pi, CFUUIDGetUUIDBytes(kIOUSBDeviceInterfaceID500),(LPVOID*)&g_usb);
      (*pi)->Release(pi);
    }
    if (g_usb){
      UInt64 f; AbsoluteTime a;
      if ((*g_usb)->GetBusFrameNumberWithTime(g_usb,&f,&a)==kIOReturnSuccess){ IOObjectRelease(dev); IOObjectRelease(it); return 0; }
      (*g_usb)->Release(g_usb); g_usb=NULL;
    }
    IOObjectRelease(dev);
  }
  IOObjectRelease(it); return -1;
}
static void usb_close(void){ if (g_usb){ (*g_usb)->Release(g_usb); g_usb=NULL; } }
// Read the bus frame clock as (frame number, host mono-ns of that frame's start).
//
// Preferred path — microframe EDGE-HUNT: IOUSBDeviceInterface500 exposes GetBusMicroFrameNumber
// (the xHCI MFINDEX 125 us counter paired with a time-of-read, NOT a hardware anchor). Spin-read
// until the counter increments: the transition pins a microframe boundary to the host clock to
// within the bracketed width of ONE call (a few us), an 8x finer and self-validating anchor than
// GetBusFrameNumberWithTime's driver-supplied SOF pairing. Reads bracketed with mach timestamps;
// a wide bracket means preemption mid-call, so hunt again and keep the tightest edge.
// Fallback — GetBusFrameNumberWithTime (the proven +/-70 us harness path) when microframes are
// unavailable or the hunt keeps getting preempted.
static int g_no_micro = 0;
static int usb_frame(uint64_t *frame, double *host_mono_ns){
  if (!g_usb) return -1;
  if (!g_no_micro){
    double best_w=1e18, best_t=0; uint64_t best_m=0; int have=0;
    for (int hunt=0; hunt<3 && !have; hunt++){
      UInt64 m0; AbsoluteTime a;
      if ((*g_usb)->GetBusMicroFrameNumber(g_usb,&m0,&a)!=kIOReturnSuccess){
        g_no_micro=1; fprintf(stderr,"[pccd] no microframe clock — using 1 ms frame API\n"); break;
      }
      // spin across one 125 us boundary (<=200 us worst case per hunt)
      for (int i=0;i<400;i++){
        UInt64 m; double t0=now_mono_ns();
        if ((*g_usb)->GetBusMicroFrameNumber(g_usb,&m,&a)!=kIOReturnSuccess){ g_no_micro=1; break; }
        double t1=now_mono_ns();
        if (m!=m0){                                        // the boundary fell inside THIS call
          double w=t1-t0;
          if (w<best_w){ best_w=w; best_m=(uint64_t)m; best_t=0.5*(t0+t1); }
          if (w<20e3) have=1;                              // <20 us bracket: clean edge, done
          break;
        }
      }
      if (best_w<1e18) have = have || hunt==2;             // after 3 hunts take the tightest seen
    }
    if (!g_no_micro && best_w<1e18){
      // best_m just STARTED at best_t (+/- best_w/2). Anchor at the containing frame's start so
      // the dframe math downstream is unchanged.
      *frame = best_m>>3;
      *host_mono_ns = best_t - (double)(best_m&7)*125e3;
      return 0;
    }
    if (!g_no_micro) return -1;
  }
  AbsoluteTime a; UInt64 f;
  if ((*g_usb)->GetBusFrameNumberWithTime(g_usb,&f,&a)!=kIOReturnSuccess) return -1;
  *frame = (uint64_t)f;
  *host_mono_ns = (double)abstime_u64(a)*g_ns;
  return 0;
}
// -T: open the clock's USB device and print a burst of frame-clock reads with bracket widths —
// a hardware sanity check for the microframe path without touching the serial port (safe to run
// while the daemon owns the tty).
static int frame_probe(void){
  if (usb_open(-1)!=0){ fprintf(stderr,"[pccd] frame probe: no clock found on USB\n"); return 1; }
  fprintf(stderr,"[pccd] frame probe — microframe edge-hunt vs GetBusFrameNumberWithTime:\n");
  fprintf(stderr,"  (delta = edge-hunt anchor minus WithTime anchor for the same frame timeline;\n"
                 "   a stable delta means both clocks agree, its scatter shows which is cleaner)\n");
  for (int i=0;i<8;i++){
    uint64_t fm; double tm;
    int mok = usb_frame(&fm,&tm)==0 && !g_no_micro;
    UInt64 fw; AbsoluteTime a;
    int wok = (*g_usb)->GetBusFrameNumberWithTime(g_usb,&fw,&a)==kIOReturnSuccess;
    if (!mok || !wok){
      fprintf(stderr,"  micro=%s withtime=%s\n", mok?"ok":"FAIL", wok?"ok":"FAIL");
      if (!wok){ usb_close(); return 1; }
    } else {
      double tw=(double)abstime_u64(a)*g_ns;
      // both anchors name a frame start on the same mono clock: project WithTime's anchor onto
      // the edge-hunted frame and difference them.
      double delta_us = (tm - (tw + (double)((int64_t)(fm-(uint64_t)fw))*1e6))*1e-3;
      fprintf(stderr,"  frame=%8llu  edge-hunt=%.6fs  withtime(frame %llu)=%.6fs  delta=%+8.1fus\n",
              (unsigned long long)fm, tm*1e-9, (unsigned long long)fw, tw*1e-9, delta_us);
    }
    struct timespec ts={0,250*1000*1000}; nanosleep(&ts,NULL);   // 250 ms between reads
  }
  usb_close();
  fprintf(stderr,"[pccd] frame probe done (%s)\n", g_no_micro?"frame API — microframes unavailable":"microframe edge-hunt active");
  return 0;
}
#else
static int  usb_open(long loc){ (void)loc; return -1; }
static void usb_close(void){}
static int  usb_frame(uint64_t *frame, double *host_mono_ns){ (void)frame; (void)host_mono_ns; return -1; }
static int  frame_probe(void){ fprintf(stderr,"[pccd] frame probe: no USB frame clock on this platform (macOS only)\n"); return 1; }
#endif

// ---- serial (read-write: PCC commands flow back through us) --------------------------------------
static char g_devpath[512];   // matches devbuf; /dev/serial/by-id/ paths can be long
static int serial_open(const char *path){
  int fd = open(path, O_RDWR | O_NOCTTY | O_NONBLOCK | O_CLOEXEC);   // CLOEXEC: don't leak the tty to curl/tar, or to an execv relaunch
  if (fd < 0) return -1;
  // Exclusive: once we own the port, a second pccd's open() fails instead of both reading the same
  // stream and splitting the bytes (which silently corrupts both). Advisory, but every pccd sets it.
  if (ioctl(fd, TIOCEXCL) != 0) { /* not a tty (e.g. test path) — harmless */ }
  struct termios t; tcgetattr(fd,&t); cfmakeraw(&t);
  t.c_cc[VMIN]=0; t.c_cc[VTIME]=0;
  cfsetispeed(&t,B115200); cfsetospeed(&t,B115200);
  tcsetattr(fd,TCSANOW,&t);
  snprintf(g_devpath,sizeof g_devpath,"%s",path);
  return fd;
}
// The clock's own port, by its USB IDs. Another board's port is left alone: opening one resets some boards, and
// this one would be sent commands. -d names a port that this does not know.
static int serial_autopick(char *out, size_t n, int *others){
  Port p[32]; int k=serial_ports(p,32), hit=-1;
  for (int i=0;i<k;i++) if (p[i].vid==CLOCK_VID && p[i].pid==CLOCK_PID && (hit<0 || strcmp(p[i].path,p[hit].path)<0)) hit=i;   // two clocks: always the same one
  *others = k-(hit>=0);
  if (hit<0) return -1;
  snprintf(out,n,"%s",p[hit].path); return 0;
}
static long serial_location(const char *dev){                  // -1 = not on USB, or not known
  char real[4096]; Port p[32]; int k=serial_ports(p,32);
  const char *a = realpath(dev,real) ? strchr(real,'.') : NULL;  // /dev/cu.usbmodem1 and /dev/tty.usbmodem1 are one port
  for (int i=0;i<k && a;i++){ const char *b=strchr(p[i].path,'.'); if (b && !strcmp(a,b)) return p[i].loc; }
  return -1;
}

// Assert `pps = on` on the clock's serial port. See g_last_ppson above: the firmware only emits the
// $PMTXTS we feed chrony with when this is on, the config default is off, and any app that sends
// `pps = off` on disconnect would otherwise silently end our stratum-1 feed. Idempotent + cheap.
static void raw_line(const char *line, int tx);   // the full-stream recorder (below): commands are part of the record
// ---- a command to the clock -----------------------------------------------------------------------
// The port does not wait. When the clock has stopped reading, the port's queue fills: a write is then refused, or
// takes a part. The stream record gets a command when the port has all of it, so the record says what was
// written. The rest of a command that the port took in part is kept here and goes out before anything else:
// without it the clock would read the part and the next command as one line. A command that the port refused is
// not sent later. The log says when that begins, and how many it was.
static char g_cmd_rest[320], g_cmd_held[320];    // the rest that is not written yet, and its command for the record
static int  g_cmd_rest_n = 0;
static long g_cmd_refused = 0;                   // refused in a row
static void clock_port_new(void){ g_cmd_rest_n=0; g_cmd_refused=0; }   // the rest belonged to the port that is gone
static int clock_rest(int sfd){                  // 1: nothing waits
  while (sfd>=0 && g_cmd_rest_n>0){
    ssize_t w=write(sfd,g_cmd_rest,(size_t)g_cmd_rest_n);
    if (w<0 && errno==EINTR) continue;
    if (w<=0) return 0;
    g_cmd_rest_n-=(int)w; memmove(g_cmd_rest,g_cmd_rest+w,(size_t)g_cmd_rest_n);
    if (!g_cmd_rest_n) raw_line(g_cmd_held,1);
  }
  return g_cmd_rest_n==0;
}
static int clock_send(int sfd, const char *cmd){ // 1: written. 0: written in part, the rest waits. -1: not sent
  char b[sizeof g_cmd_rest]; int n=snprintf(b,sizeof b,"%s\r\n",cmd);     // the firmware ends a line with CR LF
  if (sfd<0 || n<=2 || n>=(int)sizeof b) return -1;
  ssize_t w=-1;
  if (clock_rest(sfd)) do w=write(sfd,b,(size_t)n); while (w<0 && errno==EINTR);
  if (w<=0){
    if (!g_cmd_refused++) fprintf(stderr,"[pccd] the clock's port takes no more: a command was not sent\n");
    return -1;
  }
  if (g_cmd_refused){ fprintf(stderr,"[pccd] the clock's port takes commands again: %ld %s not sent\n",g_cmd_refused,g_cmd_refused==1?"was":"were"); g_cmd_refused=0; }
  if (w==n){ raw_line(cmd,1); return 1; }
  g_cmd_rest_n=n-(int)w; memcpy(g_cmd_rest,b+w,(size_t)g_cmd_rest_n); snprintf(g_cmd_held,sizeof g_cmd_held,"%s",cmd);
  return 0;
}
static void pps_assert(int sfd){
  if (sfd < 0) return;
  clock_send(sfd,"pps = on");
  g_last_ppson = now_mono_ns();
}

// ---- chrony SOCK refclock client ------------------------------------------------------------------
// chrony's refclock SOCK datagram (refclock_sock.c). Compiled on the same platform as chronyd, so
// the struct layout matches the local chrony build.
struct sock_sample { struct timeval tv; double offset; int pulse; int leap; int _pad; int magic; };
#define SOCK_MAGIC 0x534f434b
static int g_chrony = -1;
static int g_chrony_warned = 0;
static int g_chrony_full = 0;            // chronyd has stopped reading: said once
static void chrony_try_connect(void){
  if (g_chrony >= 0 || opt_dry) return;
  int fd = socket(AF_UNIX, SOCK_DGRAM, 0);
  if (fd < 0) return;
  fcntl(fd, F_SETFD, FD_CLOEXEC);
  struct sockaddr_un a; memset(&a,0,sizeof a); a.sun_family=AF_UNIX;
  snprintf(a.sun_path,sizeof a.sun_path,"%s",opt_sock);
  if (connect(fd,(struct sockaddr*)&a,sizeof a)==0){ g_chrony=fd; g_chrony_warned=0; fprintf(stderr,"[pccd] chrony SOCK connected: %s\n",opt_sock); }
  else {
    // chronyd creates the socket root-owned without the group/other write bit, so an unprivileged
    // pccd gets EACCES — a silent retry loop here cost a debugging session. Warn once PER OUTAGE
    // (chronyd restarts recreate the socket root-only, so this recurs; re-armed on every connect).
    if (errno==EACCES && !g_chrony_warned){
      g_chrony_warned = 1;
      fprintf(stderr,"[pccd] chrony socket %s exists but PERMISSION DENIED — run\n"
                     "[pccd]   sudo chmod 666 %s\n"
                     "[pccd] (after every chronyd restart), or run pccd itself as root.\n",opt_sock,opt_sock);
    }
    close(fd);
  }
}
static void chrony_send(double wall_of_pps, double offset){
  if (g_chrony < 0) return;
  struct sock_sample s; memset(&s,0,sizeof s);
  s.tv.tv_sec  = (time_t)wall_of_pps;
  s.tv.tv_usec = (suseconds_t)((wall_of_pps - (double)s.tv.tv_sec)*1e6);
  s.offset = offset;                                    // true - system
  s.pulse = 0; s.leap = 0; s.magic = SOCK_MAGIC;
  if (send(g_chrony,&s,sizeof s,MSG_DONTWAIT) < 0){
    if (errno==EAGAIN || errno==EWOULDBLOCK || errno==ENOBUFS){   // chronyd is not reading: lose this sample, keep the loop going
      if (!g_chrony_full) fprintf(stderr,"[pccd] chronyd is not reading its socket — samples are dropped until it does\n");
      g_chrony_full = 1; return;
    }
    fprintf(stderr,"[pccd] chrony SOCK send failed (%s) — feed lost, reconnecting (did chronyd restart?)\n",strerror(errno));
    close(g_chrony); g_chrony=-1;
  }
  g_chrony_full = 0;
}

// ---- is this pulse usable ------------------------------------------------------------------------
// The message that names a pulse comes just after it: in 2.5 million of them, half within 1 ms, 99.9% within
// 64 ms and one in 7500 later than 200 ms. A pulse placed further away than that was placed by a counter
// that isn't this clock's, or by the wrong turn of the 11-bit frame number (2048 ms).
static int pulse_on_time(double pps_mono, double rx_mono){ double late=(rx_mono-pps_mono)*1e-6; return late>=-2 && late<=200; }
static int g_strays=0;                       // pulses in a row that were not
// Pulses more than 0.5 s from the system's time are not used: the clock may name the wrong second. When they
// keep coming it is the computer that is out, and chrony cannot correct it from here. Say so, once each time.
#define FAR_MIN 3                            // in a row: one odd pulse is not an outage
static int g_far_n=0; static double g_far=0, g_far_mono=0;
static void far_note(double offset){
  g_far=offset; g_far_mono=now_mono_ns();
  if (++g_far_n==FAR_MIN) fprintf(stderr,"[pccd] this computer's time is %.1f s %s the clock's — its pulses are not used until that is under 0.5 s. Set the computer's time once, from an NTP server or by hand.\n",fabs(offset),offset>0?"behind":"ahead of");
}
static void far_over(void){
  if (g_far_n>=FAR_MIN) fprintf(stderr,"[pccd] this computer's time is within 0.5 s again\n");
  g_far_n=0;
}

// ---- the rate of the clock's cycle counter -------------------------------------------------------
// The clock counts cycles of its own oscillator (DWT, 80 MHz) and names the count at each pulse. The difference of
// two pulses is the rate, and the rate turns the count from a USB frame to the pulse into time.
// A reading is the difference as it came, so one early pulse, or a gap in which the 32-bit count went round, gives
// a number that is no rate. An oscillator moves by parts in a million, slowly: a reading within RATE_NEAR of the
// learned rate refines it, and any other one changes nothing. Only a rate that holds for RATE_LOST readings
// without a break replaces the learned one (the oscillator was changed, or the first rate was wrong); the first
// rate itself takes RATE_FIRST readings that agree.
#define RATE_NEAR  1e-4      // 100 ppm, 8000 cycles: far above the drift of one second, far below a wrong reading
#define RATE_FIRST 2
#define RATE_LOST  8
typedef struct { double f; int have; double cand; int ncand; } Rate;
static int rate_note(Rate *r, double d){                      // 1: a learned rate was replaced
  if (!(d>60000000 && d<100000000)){ r->ncand=0; return 0; }
  if (r->have && fabs(d-r->f) <= r->f*RATE_NEAR){ r->f=0.9*r->f+0.1*d; r->ncand=0; return 0; }
  if (r->ncand && fabs(d-r->cand) <= r->cand*RATE_NEAR){ r->cand=0.9*r->cand+0.1*d; r->ncand++; }
  else { r->cand=d; r->ncand=1; }
  if (r->ncand < (r->have ? RATE_LOST : RATE_FIRST)) return 0;
  int was=r->have; r->f=r->cand; r->have=1; r->ncand=0;
  return was;
}

// ---- SOF-clock regression (Linux [sof]-class path; validated against IOKit on macOS) --------------
// The firmware names, for each PPS, the USB SOF frame nearest the edge and the DWT cycle offset from
// that SOF to the edge. macOS learns that frame's host time from IOKit; Linux has no such API — but
// the device's SOF counter is driven by the host's 1 ms SOF packets, so it is locked to the host
// clock. Regressing sentence-arrival-time against the (unwrapped) frame number over a sliding window
// recovers the host frame period (slope) and phase (intercept), giving host-time-of-frame for any
// frame; the random USB delivery jitter averages out in the fit, leaving only a constant delivery
// bias (folded into -o, exactly as raw arrival is). Then, using the firmware's cycle counts,
//   PPS host time = fit(sof_frame) + (dwt_pps - dwt_sof) / f_dwt.
// This is the macOS SOF correlation reproduced in pure userspace — no root, no usbmon, no kernel
// module — from fields already on the wire. On macOS we run it beside the IOKit anchor purely to
// measure it against hardware truth (reg_dsum/dsq below); production there still uses IOKit.
#define REG_WIN 300          // ~5 min of 1 Hz samples in the fit window
#define REG_MIN 40           // fit is trusted only past this many samples (else caller uses arrival)
static double reg_frame[REG_WIN], reg_tarr[REG_WIN];
static int    reg_n=0, reg_idx=0;
static double reg_mono_frame=0;                 // running unwrapped 11-bit frame count
static int    reg_have_prev=0; static unsigned reg_prev_raw=0; static double reg_prev_epoch=0;
static double reg_rate=1000.0;                  // frames/sec estimate, for wrap disambiguation
static double reg_dsum=0, reg_dsq=0; static long reg_dn=0;   // macOS validation: reg-vs-IOKit delta
#define REG_LATE 50          // ms from the line: a message read that late (pccd was held) is no point of it
#define REG_LOST 30          // so many in a row: the line itself no longer holds, and is learned again
#define REG_NEAR 600         // s after the newest point: further ahead than that the line cannot say where a frame is
static int    reg_late=0;
static void reg_reset(void){ reg_n=0; reg_idx=0; reg_late=0; reg_have_prev=0; reg_mono_frame=0; reg_rate=1000.0; }
// The line through the points: *at is where frame `x` is on the computer's clock (mono-ns), *per the ns a frame
// takes (~1e6). Frames are counted from `x` and times from the newest point, so the sums stay small. Counted from
// the opening of the port and the start of the computer they lost their last digits: a tenth of a millisecond
// after 30 days, more than ten milliseconds after 100. 0 when the points make no line.
static int reg_line(double x, double *at, double *per){
  if (reg_n < 2) return 0;
  double t0=reg_tarr[(reg_idx+REG_WIN-1)%REG_WIN], Sx=0,Sy=0,Sxx=0,Sxy=0;
  for (int i=0;i<reg_n;i++){ double f=reg_frame[i]-x,t=reg_tarr[i]-t0; Sx+=f; Sy+=t; Sxx+=f*f; Sxy+=f*t; }
  double den = (double)reg_n*Sxx - Sx*Sx;
  if (den <= 0) return 0;
  *per = ((double)reg_n*Sxy - Sx*Sy)/den; *at = t0 + (Sy - *per*Sx)/reg_n;
  return 1;
}
// Feed one PPS sample; return the reconstructed PPS host-mono-ns, or NAN until REG_MIN history.
static double reg_pps_mono(unsigned sof_raw, uint32_t dwt_pps, uint32_t dwt_sof,
                           double epoch, double t_arr_mono, double f_dwt){
  double egap = epoch - reg_prev_epoch, at, per;
  if (!reg_have_prev || egap >= 3600){                        // an hour without a pulse: too long to count the frames across, so the line is learned again
    reg_n=0; reg_idx=0; reg_late=0; reg_mono_frame = sof_raw; reg_have_prev = 1;
  } else {
    long dr = (long)((sof_raw - reg_prev_raw) & 0x7FF);       // 0..2047 low-side delta
    if (egap > 0.5){                                          // place multi-second holes via epoch
      double k = (egap*reg_rate - (double)dr)/2048.0;         // wraps the &0x7FF mask hid
      dr += 2048L * (long)(k + (k>=0?0.5:-0.5));
      if (dr < 0) dr = (long)((sof_raw - reg_prev_raw) & 0x7FF);
    }
    reg_mono_frame += (double)dr;
  }
  reg_prev_raw = sof_raw; reg_prev_epoch = epoch;
  double edge = (double)(int32_t)(dwt_pps-dwt_sof)/f_dwt*1e9; // from this SOF to the pulse
  // When pccd was held for some seconds (a slow disk, a stopped process), it reads the messages of that time all
  // at once. As points they would bend the line for as long as they stay in it, five minutes, and every pulse
  // would be placed wrong by up to a third of a second. The line says where this frame is; a message far from
  // that is not made a point, and the pulse is placed by the line alone.
  if (reg_n >= REG_MIN && reg_mono_frame-reg_frame[(reg_idx+REG_WIN-1)%REG_WIN] < REG_NEAR*1000.0
      && reg_line(reg_mono_frame,&at,&per) && fabs(t_arr_mono-at) > REG_LATE*1e6){
    if (++reg_late < REG_LOST) return at + edge;
    reg_n=0; reg_idx=0;
  }
  reg_late=0;
  reg_frame[reg_idx]=reg_mono_frame; reg_tarr[reg_idx]=t_arr_mono;
  reg_idx=(reg_idx+1)%REG_WIN; if (reg_n<REG_WIN) reg_n++;
  if (reg_n < REG_MIN || !reg_line(reg_mono_frame,&at,&per)) return NAN;
  if (per > 0.5e6 && per < 2.0e6) reg_rate = 1e9/per;         // refine frames/sec from the slope
  return at + edge;                                           // host mono-ns of this SOF (+const bias), then on to the pulse
}

// ---- sample prefilter -----------------------------------------------------------------------------
// Raw per-second offsets carry ~tens-of-us scatter (SOF path) or worse (arrival path), plus rare
// large outliers from USB retries / IRQ preemption. chrony's refclock median filter handles neither
// one-sided tails nor slew-chasing well, so condition the stream here first:
//   gate      — reject any sample more than 3 robust-sigma (MAD-estimated over the last PF_WIN raw
//               offsets, 5 us floor) from the running median; outliers never reach chrony.
//   aggregate — accumulate PF_AGG accepted samples, send ONE sample per group: trimmed mean of the
//               offsets (drop top/bottom quarter) stamped at the group's centre time, so local
//               clock drift across the group cancels to first order.
// Scatter drops ~sqrt(PF_AGG) and chrony's updates stop chasing individual samples. -r bypasses.
#define PF_WIN 64
#define PF_AGG 8
static double pf_ring[PF_WIN]; static int pf_cnt=0, pf_idx=0;
static double pf_at[PF_AGG], pf_ao[PF_AGG]; static int pf_an=0;
static long   pf_rejects=0, pf_groups=0;
static double pf_last_sig=0;              // latest MAD-derived sigma (s) — the history log's jitter column

// Raw pre-gate sample ring: every offset that enters the prefilter, in memory only (~10 min at 1/s).
// This is the ONE place the raw stream survives — the flight-recorder archive keeps only the
// post-filter output. GET /raw serves it so the app's SIGNAL PATH panel can run its (identical)
// prefilter math on this clock's REAL samples instead of a model. Cleared when the port drops.
#define RAW_N 600
static struct { uint32_t t; float off_us; } raw_ring[RAW_N];
static int raw_head=0, raw_cnt=0;
static void raw_capture(double wall, double off){
  raw_ring[raw_head].t = (uint32_t)llround(wall+off);          // the second the pulse names, also when this computer is a little behind
  raw_ring[raw_head].off_us = (float)(off*1e6);
  raw_head = (raw_head+1)%RAW_N; if (raw_cnt<RAW_N) raw_cnt++;
}
static void (*pf_sink)(double wall, double off) = NULL;   // production: chrony; self-test: recorder
static int dbl_cmp(const void *a, const void *b){
  double x=*(const double*)a, y=*(const double*)b; return x<y?-1:(x>y?1:0);
}
static double median_inplace(double *v, int n){
  qsort(v,n,sizeof(double),dbl_cmp);
  return (n&1) ? v[n/2] : 0.5*(v[n/2-1]+v[n/2]);
}
static void pf_reset(void){ pf_cnt=0; pf_idx=0; pf_an=0; }
static void pf_push(double wall, double off){
  int rejected = 0;
  raw_capture(wall, off);   // record the pre-gate sample (incl. outliers) for GET /raw
  if (pf_cnt >= 16){
    double tmp[PF_WIN], dev[PF_WIN];
    memcpy(tmp,pf_ring,pf_cnt*sizeof(double));
    double med = median_inplace(tmp,pf_cnt);
    for (int i=0;i<pf_cnt;i++) dev[i]=fabs(pf_ring[i]-med);
    double sig = 1.4826*median_inplace(dev,pf_cnt);       // MAD -> sigma for a normal core
    pf_last_sig = sig;                                    // pre-floor: the history log wants the real spread
    if (sig < 5e-6) sig = 5e-6;                           // floor: never gate tighter than 5 us
    if (fabs(off-med) > 3.0*sig){
      rejected = 1; pf_rejects++;
      if (opt_verb) fprintf(stderr,"[pccd] prefilter REJECT offset=%+11.6fs (median %+11.6fs, gate %.0fus)\n",off,med,3.0*sig*1e6);
    }
  }
  pf_ring[pf_idx]=off; pf_idx=(pf_idx+1)%PF_WIN; if (pf_cnt<PF_WIN) pf_cnt++;
  if (rejected) return;
  if (pf_an && wall-pf_at[pf_an-1] > 2.5) pf_an=0;        // two pulses or more were left out: after a step of the computer's clock the group would mix both sides of it
  pf_at[pf_an]=wall; pf_ao[pf_an]=off; pf_an++;
  if (pf_an < PF_AGG) return;
  double o[PF_AGG]; memcpy(o,pf_ao,sizeof o);
  qsort(o,PF_AGG,sizeof(double),dbl_cmp);
  double so=0; for (int i=PF_AGG/4;i<PF_AGG-PF_AGG/4;i++) so+=o[i];
  so /= PF_AGG-2*(PF_AGG/4);
  double st=0; for (int i=0;i<PF_AGG;i++) st+=pf_at[i];
  st /= PF_AGG;
  pf_an=0; pf_groups++;
  if (pf_sink) pf_sink(st,so);
}
static double pt_off[16], pt_wall[16]; static int pt_n=0;
static void pf_test_sink(double wall, double off){ if (pt_n<16){ pt_wall[pt_n]=wall; pt_off[pt_n]=off; pt_n++; } }
// ---- history: the flight recorder -----------------------------------------------------------------
// The daemon is the always-on component, so it keeps the record. Two row types in a plain daily file
// (<histdir>/YYYY-MM-DD.log, UTC):
//   T,<epoch>,<offset_us>,<jitter_us>,<ppm>,<temp_c>       one per prefilter group (~8 s)
//   S,<epoch>,<fix>,<used>,<hdop>,<PRN:az:el:cn0;...>      one sky snapshot per 60 s
//   P,<epoch>,<lat>,<lon>,<alt_m>,<hdop>,<pdop>,<vdop>,<fixtype>,<used>   one position sample per 10 s, while fixed
//   C,<epoch>,<dwt_ticks>,<residual_ns>                    the clock's own 1 Hz phase, from $PMTXTS:
//       dwt_ticks   = DWT cycles this second - 80,000,000 (12.5 ns each): the FREE-RUNNING crystal's
//                     frequency error, the quantity the firmware's ADEV integrates (empty across a gap
//                     or on firmware without the DWT fields)
//       residual_ns = the disciplined clock's sub-ms position at the PPS edge, centred and 1 ms-folded
//                     like the app's ppsts.js. SysTick is re-pinned every second, so this is the loop's
//                     per-second residual, not accumulated phase.
// Real-only by construction: pccd never sees a simulation. A missing span IS the record of the clock
// being unplugged. Files rotate at UTC midnight. After that clean-up is due: days older than opt_retain go,
// and days older than HIST_GZ_AFTER are gzipped (YYYY-MM-DD.log.gz), read back through the system gzip.
// The app reads it back through GET /history with server-side decimation (hist_query below); the
// standard-format exports stream from hist_export.
static const char *opt_hist = NULL;      // -H dir ("off" disables); main() defaults it next to the exe
static int  opt_hist_off = 0;            // -H off given: the default derivation must not re-enable it
static int  opt_retain = 365;            // -R days: prune files older than this at rotation
static FILE *g_histf = NULL;
static char g_hist_day[16] = "";         // "YYYY-MM-DD" the open file belongs to
static double g_last_ppm = 0, g_last_temp = 0; static int g_have_tstats = 0;

// Live satellite table fed by GSV; snapshotted (not streamed) so cadence stays fixed. A place is free again
// when its satellite has not been seen for HS_OLD seconds.
#define HS_OLD 90
#define HS_MAX 96
static struct { char tk[3]; int prn, az, el, cn0; double seen; } hs_sat[HS_MAX];
static int hs_n = 0;
static struct { int fix, used, type; double hdop, pdop, vdop, lat, lon, alt; double seen; } hs_fix = {0,0,0,0,0,0,0,0,0,0};

// Satellites used in the fix, as the last second's GSA lines list them (12 in each, one line or more for each
// system). GGA has room for 12 in all: it counts only when there is no GSA.
static int    gsa_sum = 0, gsa_open = 0, gsa_used = 0;
static double gsa_seen = 0;
static int hs_used(double now){ return gsa_seen>0 && fabs(now-gsa_seen)<=15 ? gsa_used : hs_fix.used; }
// The UTC day of `t`, as the day files are named. Empty when `t` has no date of that form (the year 10000, say):
// the clock's own date comes through here too, and what strftime leaves behind when it fails has no end.
static void hist_day_of(time_t t, char *out, size_t cap){
  struct tm tm; if (!gmtime_r(&t,&tm) || strftime(out,cap,"%Y-%m-%d",&tm)!=10) out[0]=0;
}
// A recorder day file: strictly YYYY-MM-DD.log, or YYYY-MM-DD.log.gz once compressed. 1 = plain, 2 = gz.
static int hist_dayname(const char *n){
  size_t l=strlen(n);
  if (l<14 || n[4]!='-' || n[7]!='-') return 0;
  for (int i=0;i<10;i++) if (i!=4 && i!=7 && (n[i]<'0'||n[i]>'9')) return 0;
  if (l==14 && !strcmp(n+10,".log")) return 1;
  if (l==17 && !strcmp(n+10,".log.gz")) return 2;
  return 0;
}
// gzip, by absolute path: the main loop never runs with a pinned PATH, and a root daemon must not
// resolve a helper through whatever PATH it inherited.
static const char *gzip_path(void){
  static const char *c[] = { "/usr/bin/gzip", "/bin/gzip" };
  for (unsigned i=0;i<sizeof c/sizeof *c;i++) if (access(c[i],X_OK)==0) return c[i];
  return NULL;
}
static void shq(char *out, size_t cap, const char *in);       // defined with the HTTP helpers
// Open a recorder file for reading: `plain` itself, else `plain`.gz through `gzip -dc`. A file that is
// mid-compression still has its plain copy (gzip removes it only after the .gz is complete).
static FILE *open_maybe_gz(const char *plain, int *piped){
  *piped=0;
  struct stat st; FILE *fp; int fd=open(plain,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);   // a link here is not a recording: see rec_fd
  if (fd>=0){ if (fstat(fd,&st)==0 && S_ISREG(st.st_mode) && (fp=fdopen(fd,"r"))) return fp; close(fd); }
  char p[4500]; snprintf(p,sizeof p,"%s.gz",plain);
  const char *gz=gzip_path();
  if (!gz || lstat(p,&st)!=0 || !S_ISREG(st.st_mode)) return NULL;
  char q[4600], cmd[4800]; shq(q,sizeof q,p); snprintf(cmd,sizeof cmd,"%s -dc %s 2>/dev/null",gz,q);
  fp=popen(cmd,"r"); if (fp) *piped=1;
  return fp;
}
static FILE *hist_open_day(const char *day, int *piped){
  char p[4400]; snprintf(p,sizeof p,"%s/%s.log",opt_hist,day);
  return open_maybe_gz(p,piped);
}
static void hist_close_day(FILE *fp, int piped){ if (piped) pclose(fp); else fclose(fp); }
static int g_clean_due = 0;              // a file was closed: 1 = compress closed hours, 2 = the days, and what is too old
// When a recording cannot be written (a full disk, a folder that is not ours), the log says so once, and /health for
// as long as it lasts. The next line tries again.
#ifndef REC_S                            // shorter in a test
#define REC_S 60                         // seconds without another failure: then it is written again
#endif
static char   g_rec_err[96] = "";
static double g_rec_bad = 0;
static void rec_failed(int e){
  g_rec_bad=now_mono_ns();
  if (!strcmp(g_rec_err,strerror(e))) return;
  snprintf(g_rec_err,sizeof g_rec_err,"%s",strerror(e)); fprintf(stderr,"[pccd] the recording cannot be written: %s\n",g_rec_err);
}
static void rec_look(void){
  if (!g_rec_err[0] || now_mono_ns()-g_rec_bad<REC_S*1e9) return;
  g_rec_err[0]=0; fprintf(stderr,"[pccd] the recording is written again\n");
}
// Write out what `f` holds. After a failure a row may stand there in part: the next one begins on a line of its own.
static void rec_flush(FILE *f){
  if (fflush(f)==0 && !ferror(f)) return;
  rec_failed(errno); fputc('\n',f); clearerr(f);
}
// One of the recorder's own files, to write: `name` in the recordings folder, or in its folder `sub`. No link is
// followed, in `sub` or in the name, and only a plain file is opened. As a service pccd is root: a link here would
// let whoever made it choose the file that is written, and a pipe would hold the loop. CLOEXEC: the file is not
// passed on to curl, gzip or the program after an update. -1 with errno.
static int rec_fd(const char *sub, const char *name, int how){
  char p[4700]; int fd, e; struct stat st;
  how |= O_WRONLY|O_CREAT|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC;
  if (sub){
    snprintf(p,sizeof p,"%s/%s",opt_hist,sub); mkdir(p,0777);
    int dir=open(p,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC); if (dir<0) return -1;
    fd=openat(dir,name,how,0666); e=errno; close(dir); errno=e;
  } else { snprintf(p,sizeof p,"%s/%s",opt_hist,name); fd=open(p,how,0666); }
  if (fd>=0 && (fstat(fd,&st)!=0 || !S_ISREG(st.st_mode))){ close(fd); fd=-1; errno=EINVAL; }
  return fd;
}
static FILE *rec_append(const char *sub, const char *name){
  int fd=rec_fd(sub,name,O_APPEND); if (fd<0) return NULL;
  FILE *f=fdopen(fd,"a"); if (!f){ int e=errno; close(fd); errno=e; }
  return f;
}
// Open (or rotate to) the file for `now`. Returns g_histf or NULL when disabled/unwritable.
static FILE *hist_file(time_t now){
  if (!opt_hist) return NULL;
  char day[16], name[24]; hist_day_of(now,day,sizeof day); if (!day[0]) return NULL;
  if (g_histf && !strcmp(day,g_hist_day)){
    struct stat st; if (fstat(fileno(g_histf),&st)==0 && st.st_nlink) return g_histf;   // removed meanwhile: the rows would go nowhere until midnight
  }
  if (g_histf){ fclose(g_histf); g_histf=NULL; }
  mkdir(opt_hist,0755); snprintf(name,sizeof name,"%s.log",day);
  if (!(g_histf=rec_append(NULL,name))) rec_failed(errno);
  else { snprintf(g_hist_day,sizeof g_hist_day,"%s",day); g_clean_due=3; }
  return g_histf;
}
static void hist_T(double wall, double off){
  FILE *f = hist_file((time_t)wall); if (!f) return;
  fprintf(f,"T,%.0f,%.1f,%.1f,%.3f,%.1f\n", wall, off*1e6, pf_last_sig*1e6,
          g_have_tstats?g_last_ppm:0.0, g_have_tstats?g_last_temp:0.0);
  rec_flush(f);
}
// NMEA-lite: only the fields the S row needs. Tolerant of empty fields; no checksum re-verify
// (these lines only fill the sky table of the recording; the pulse message, which sets time, is checked).
static int hist_tok(const char *s, int idx, char *out, size_t cap){   // 0-based field after the address
  const char *p=strchr(s,','); if(!p) return -1; p++;
  for (int i=0;i<idx;i++){ p=strchr(p,','); if(!p) return -1; p++; }
  size_t n=0; while (p[n] && p[n]!=',' && p[n]!='*' && n<cap-1){ out[n]=p[n]; n++; }
  out[n]=0; return 0;
}
// ddmm.mmmm / dddmm.mmmm -> signed decimal degrees (S/W negative).
static double nmea_deg(const char *s, int neg){
  double v=atof(s), d=trunc(v/100.0), deg=d+(v-d*100.0)/60.0; return neg?-deg:deg;
}
static void hist_feed_nmea(const char *line, double now){
  if (line[0]!='$' || line[1]=='P' || strlen(line)<10) return;   // $P...: the firmware's own lines, in between the receiver's
  const char *typ = line+3;                                  // after "$GP"/"$GN"/...
  char f[24];
  if (gsa_open && strncmp(typ,"GSA,",4)){ gsa_used=gsa_sum; gsa_seen=now; gsa_open=0; }   // the last of this second's GSA lines has been
  if (!strncmp(typ,"GGA,",4)){
    char la[24]="", ns[4]="", lo[24]="", ew[4]="";
    if (hist_tok(line,5,f,sizeof f)==0) hs_fix.fix  = atoi(f);        // quality
    if (hist_tok(line,6,f,sizeof f)==0) hs_fix.used = atoi(f);        // sats in use
    if (hist_tok(line,7,f,sizeof f)==0) hs_fix.hdop = atof(f);
    if (hist_tok(line,1,la,sizeof la)==0 && hist_tok(line,2,ns,sizeof ns)==0 &&
        hist_tok(line,3,lo,sizeof lo)==0 && hist_tok(line,4,ew,sizeof ew)==0 && la[0] && lo[0]){
      hs_fix.lat = nmea_deg(la, ns[0]=='S'); hs_fix.lon = nmea_deg(lo, ew[0]=='W');   // the P row's position
    }
    if (hist_tok(line,8,f,sizeof f)==0 && f[0]) hs_fix.alt = atof(f);  // antenna altitude, m
    hs_fix.seen = now;
  } else if (!strncmp(typ,"GSA,",4)){
    // Fix TYPE (1 none / 2 2D / 3 3D) and the PDOP/VDOP the P row carries — GGA only has HDOP.
    if (!gsa_open){ gsa_open=1; gsa_sum=0; }
    for (int i=2;i<14;i++) if (hist_tok(line,i,f,sizeof f)==0 && f[0]) gsa_sum++;
    if (hist_tok(line,1,f,sizeof f)==0 && f[0])  hs_fix.type = atoi(f);
    if (hist_tok(line,14,f,sizeof f)==0 && f[0]) hs_fix.pdop = atof(f);
    if (hist_tok(line,16,f,sizeof f)==0 && f[0]) hs_fix.vdop = atof(f);
  } else if (!strncmp(typ,"GSV,",4)){
    char tk[3] = { line[1], line[2], 0 };
    // sats start at field 3, four fields each: prn, el, az, cn0
    for (int s=0;s<4;s++){
      char prn[8]="", el[8]="", az[8]="", cn[8]="";
      if (hist_tok(line,3+s*4,prn,sizeof prn)!=0 || !prn[0]) break;
      hist_tok(line,4+s*4,el,sizeof el); hist_tok(line,5+s*4,az,sizeof az);
      if (hist_tok(line,6+s*4,cn,sizeof cn)!=0) break;       // fewer than four fields left: that was the signal number (NMEA 4.10+)
      int p_=atoi(prn); if (p_<=0) continue;
      int i;
      for (i=0;i<hs_n;i++) if (hs_sat[i].prn==p_ && !strcmp(hs_sat[i].tk,tk)) break;
      if (i==hs_n){                                          // new: an old one's place, else one at the end
        for (i=0;i<hs_n;i++) if (now-hs_sat[i].seen>HS_OLD) break;
        if (i>=HS_MAX) continue;
        if (i==hs_n) hs_n++;
        snprintf(hs_sat[i].tk,3,"%s",tk); hs_sat[i].prn=p_; }
      hs_sat[i].el=atoi(el); hs_sat[i].az=atoi(az); hs_sat[i].cn0=cn[0]?atoi(cn):-1; hs_sat[i].seen=now;
    }
  }
}
// P row: the fix once every 10 s while the clock has one — the POSITION scatter, DOP and continuity
// history that used to live only in an open tab. Self-gates on GGA freshness, like the S row.
static void hist_P(double now){
  FILE *f = hist_file((time_t)now); if (!f) return;
  if (now - hs_fix.seen > 15 || hs_fix.fix <= 0) return;      // no fresh fix -> nothing real to record
  fprintf(f,"P,%.0f,%.6f,%.6f,%.1f,%.2f,%.2f,%.2f,%d,%d\n", now, hs_fix.lat, hs_fix.lon, hs_fix.alt,
          hs_fix.hdop, hs_fix.pdop, hs_fix.vdop, hs_fix.type, hs_used(now));
  rec_flush(f);
}
// C row: one per $PMTXTS second with valid+pps. Keeps its own previous-second state for the DWT delta
// and the 1 ms fold; that state advances even with the recorder off, so a later file starts consistent.
static double hc_prev_ns = NAN; static unsigned long hc_prev_epoch = 0; static uint32_t hc_prev_dwt = 0; static int hc_have_dwt = 0;
static void hist_C(unsigned long epoch, unsigned long subms, unsigned long systick, unsigned long load, int ext, uint32_t dwt){
  double ns = NAN;
  if (load > 0){
    double ms = (double)subms + ((double)load - (double)systick) / ((double)load + 1.0);
    if (ms > 500) ms -= 1000;                                  // centre: (-500, +500] ms
    ns = ms * 1e6;
    if (!isnan(hc_prev_ns)){                                   // 1 ms attribution fold (ppsts.js foldPhase1ms)
      double best = ns;
      if (fabs(ns - 1e6 - hc_prev_ns) < fabs(best - hc_prev_ns)) best = ns - 1e6;
      if (fabs(ns + 1e6 - hc_prev_ns) < fabs(best - hc_prev_ns)) best = ns + 1e6;
      ns = best;
    }
    hc_prev_ns = ns;
  }
  char dt[24] = "";
  if (ext && hc_have_dwt && epoch - hc_prev_epoch == 1){
    int32_t d = (int32_t)((uint32_t)(dwt - hc_prev_dwt) - 80000000u);
    if (d > -80000 && d < 80000) snprintf(dt,sizeof dt,"%d",(int)d);   // |err| < 1000 ppm, else a glitch
  }
  if (ext){ hc_prev_dwt = dwt; hc_have_dwt = 1; } else hc_have_dwt = 0;
  hc_prev_epoch = epoch;
  FILE *f = hist_file((time_t)epoch); if (!f || isnan(ns)) return;
  fprintf(f,"C,%lu,%s,%.1f\n", epoch, dt, ns); rec_flush(f);
}
static void hist_S(double now){
  FILE *f = hist_file((time_t)now); if (!f) return;
  if (now - hs_fix.seen > 90 ) return;                        // no live NMEA → nothing real to record
  fprintf(f,"S,%.0f,%d,%d,%.2f,", now, hs_fix.fix, hs_used(now), hs_fix.hdop);
  int first=1;
  for (int i=0;i<hs_n;i++){
    if (now - hs_sat[i].seen > HS_OLD) continue;              // aged out of view
    fprintf(f,"%s%s%d:%d:%d:%d", first?"":";", hs_sat[i].tk, hs_sat[i].prn, hs_sat[i].az, hs_sat[i].el, hs_sat[i].cn0);
    first=0;
  }
  fputc('\n',f); rec_flush(f);
}
// ---- the full stream ------------------------------------------------------------------------------
// Every line the clock sends and every command written to it, as received, one file per UTC hour:
//   <histdir>/stream/YYYY-MM-DDTHH.nmea   `<epoch_ms> <line>`  and  `<epoch_ms> > <command>`
// REVIEW replays it through the app's own parser, so a past moment reads exactly as it did live; with
// the stamps stripped (format=nmea) it is plain NMEA for any GNSS tool. (series=stream, not raw: GET /raw
// is the pre-gate offset window.) Closed hours are gzipped, hours older than opt_raw_days go. About 12 lines/s: 56 MB a day plain, 9 MB gzipped.
static int  opt_raw_days = 30;           // -F days: full-stream retention; 0 = off
static FILE *g_rawf = NULL;
static char g_raw_hour[16] = "";         // "YYYY-MM-DDTHH" the open file belongs to
static double g_raw_flushed = 0;
static double wall_ms(void){ struct timeval tv; gettimeofday(&tv,NULL); return (double)tv.tv_sec*1000.0 + (double)tv.tv_usec/1000.0; }
static void raw_hour_of(time_t t, char *out, size_t cap){                    // empty when `t` has no such date, as hist_day_of
  struct tm tm; if (!gmtime_r(&t,&tm) || strftime(out,cap,"%Y-%m-%dT%H",&tm)!=13) out[0]=0;
}
// YYYY-MM-DDTHH.nmea (1) or YYYY-MM-DDTHH.nmea.gz (2), else 0.
static int raw_name(const char *n){
  size_t l=strlen(n);
  if (l<18 || n[4]!='-' || n[7]!='-' || n[10]!='T') return 0;
  for (int i=0;i<13;i++) if (i!=4 && i!=7 && i!=10 && (n[i]<'0'||n[i]>'9')) return 0;
  if (l==18 && !strcmp(n+13,".nmea")) return 1;
  if (l==21 && !strcmp(n+13,".nmea.gz")) return 2;
  return 0;
}
// ---- clean-up --------------------------------------------------------------------------------------
// Due when a file has been closed: a new UTC hour or day. All of it runs in one child, so the timing loop
// waits neither for a thousand names nor for gzip. One at a time, also across a restart or an update of this
// program: the child holds a lock on the folder until its last gzip has ended.
// Old recordings go only while this computer's date is right: a pulse from the clock agreed with it, within an
// hour, and it has gone on evenly since. On a wrong date everything here looks old. (While the computer sleeps
// the monotonic clock stands still: then the next pulse has to agree first.) Nothing is compressed on a wrong date
// either: the hour that it left looks closed, and is written again when the date comes back.
#define HIST_GZ_AFTER 7                  // days: the last week stays plain, so the 6H / 24H / 7D windows read at once
static int    g_clean_child = 0;
static double g_date_mono = 0, g_date_wall = 0;   // when a pulse last agreed with the date: mono-ns (0 = the last one did not), and that date
static void date_note(double epoch){ g_date_wall=(double)time(NULL); g_date_mono = fabs(epoch-g_date_wall)<3600 ? now_mono_ns() : 0; }
static int  date_ok(time_t now){ return g_date_mono>0 && fabs(((double)now-g_date_wall)-(now_mono_ns()-g_date_mono)*1e-9)<60; }
// One closed file into its .gz, whole or not at all: written under another name, tested, then moved there.
//   Stored already, and it ends with this very file: only the plain copy was left to remove.
//   Stored already, with something else: the date was wrong once and this hour came twice. The new part goes
//   behind the old one; a .gz may hold several.
//   A .gz that is damaged was cut short while the plain file was still here: it is replaced.
//   A file that has grown meanwhile is being written again (the date came back): it stays, for the next turn.
static const char STORE[] =
  "PATH=/usr/bin:/bin\n"
  "for f do z=\"$f.gz\" t=\"$f.gz.new\" n=$(($(wc -c <\"$f\"))); rm -f \"$t\"\n"
  "  if [ -s \"$z\" ] && gzip -t \"$z\" 2>/dev/null; then\n"
  "    if gzip -dc \"$z\" | tail -c $n | cmp -s - \"$f\"; then rm -f \"$f\"; continue; fi\n"
  "    cat \"$z\" >\"$t\" && gzip -c \"$f\" >>\"$t\"\n"
  "  else gzip -c \"$f\" >\"$t\"\n"
  "  fi && gzip -t \"$t\" && touch -c -r \"$f\" \"$t\" && [ $(wc -c <\"$f\") -eq $n ] && mv -f \"$t\" \"$z\" && rm -f \"$f\" || rm -f \"$t\"\n"
  "done";
#define CLEAN_MAX 512                    // files in one go; the rest at the next turn of the hour
// The recorder's own files in one folder, by name (`kind`), whose first `len` characters are the date. Older
// than `oldest`: removed. Plain, older than `before` and not the one being written: added to the list.
static int clean_dir(const char *dir, int (*kind)(const char *), size_t len, const char *oldest, const char *before, const char *open, char **list, int n){
  DIR *d=opendir(dir); if (!d) return n;
  struct dirent *e;
  while ((e=readdir(d))){
    int k=kind(e->d_name); if (!k) continue;
    char p[4700]; struct stat st; snprintf(p,sizeof p,"%s/%s",dir,e->d_name);
    if (lstat(p,&st)!=0 || !S_ISREG(st.st_mode)) continue;                 // a link with such a name is not ours: gzip would read what it points to
    if (strncmp(e->d_name,oldest,len)<0) unlink(p);
    else if (k==1 && strncmp(e->d_name,before,len)<0 && strncmp(e->d_name,open,len) && n<CLEAN_MAX && (list[n]=strdup(p))) n++;
  }
  closedir(d); return n;
}
// ---- how much the recordings may take --------------------------------------------------------------
// The days have their number (-r) and a size that does not change much. Two folders had neither:
//   stream           one file an hour, 9 MB a day as a rule, 56 MB before gzip. A clock that sends more, or -F with
//                    many days, had no end. It may take STREAM_DAY_MB for each day that it keeps: 1.9 GB for 30.
//   config-backups   a copy at every change of config.txt, and none was ever removed. The newest BACKUPS_KEEP
//                    stay, in BACKUPS_MB at most.
// What is over goes, the oldest name first, in the clean-up's child. The age of a file is its name here, so this
// keeps to the rule of the clean-up: on a date that the clock contradicts, nothing is removed at all.
#define STREAM_DAY_MB 64
#define BACKUPS_KEEP  200
#define BACKUPS_MB    8
// A name that cfg_backup() gives: config-YYYYmmdd-HHMMSS.txt, or with -2 .. -99 for more in one second. Another
// file in that folder is the owner's, and is not counted and not removed.
static int cfg_backup_own(const char *n){
  static const char shape[]="config-dddddddd-dddddd"; size_t l=strlen(n), m=sizeof shape-1;
  if (l<m+4) return 0;
  for (size_t i=0;i<m;i++) if (shape[i]=='d' ? !isdigit((unsigned char)n[i]) : n[i]!=shape[i]) return 0;
  const char *t=n+m;
  if (*t=='-'){ t++; if (!isdigit((unsigned char)*t)) return 0; t++; if (isdigit((unsigned char)*t)) t++; }
  return !strcmp(t,".txt");
}
typedef struct { char name[32]; long long size; } CleanFile;
static int clean_by_name(const void *a, const void *b){ return strcmp(((const CleanFile*)a)->name,((const CleanFile*)b)->name); }
// The files of one `kind` in a folder may take `room` bytes and be `keep` in number. The oldest names go until
// both hold. The file that is open (the first `olen` characters of its name) stays. Returns how many went.
static int clean_bound(const char *dir, int (*kind)(const char *), const char *open, size_t olen, long long room, long keep){
  DIR *d=opendir(dir); if (!d) return 0;
  CleanFile *f=NULL; size_t n=0, cap=0; long long total=0; struct dirent *e; int gone=0, whole=1;
  while (whole && (e=readdir(d))){
    if (!kind(e->d_name) || strlen(e->d_name)>=sizeof f->name) continue;
    char p[4700]; struct stat st; snprintf(p,sizeof p,"%s/%s",dir,e->d_name);
    if (lstat(p,&st)!=0 || !S_ISREG(st.st_mode)) continue;                 // a link with such a name is not ours
    if (n==cap){ size_t c=cap?cap*2:256; CleanFile *g=realloc(f,c*sizeof *f); if (!g){ whole=0; break; } f=g; cap=c; }
    snprintf(f[n].name,sizeof f[n].name,"%s",e->d_name); f[n].size=(long long)st.st_size; total+=f[n].size; n++;
  }
  closedir(d);
  if (whole && n){                                                         // with a part of the list, the oldest is not known
    qsort(f,n,sizeof *f,clean_by_name);
    long left=(long)n;
    for (size_t i=0; i<n && (total>room || left>keep); i++){
      if (open && olen && !strncmp(f[i].name,open,olen)) continue;
      char p[4700]; snprintf(p,sizeof p,"%s/%s",dir,f[i].name);
      if (unlink(p)==0){ total-=f[i].size; left--; gone++; }
    }
  }
  free(f); return gone;
}
static void child_init(int keep);        // below, with the clock's drive
// now: the date, and `dated` whether it is confirmed. wait: for the self-test.
static void clean_run(time_t now, int dated, int wait){
  if (!opt_hist) return;
  pid_t k=fork();
  if (k<0) return;
  if (k>0){ if (wait) waitpid(k,NULL,0); else g_clean_child=k; return; }
  if (!g_rawf) raw_hour_of(now,g_raw_hour,sizeof g_raw_hour);   // no line yet since the start: the next one goes into this hour's file
  child_init(-1); setpriority(PRIO_PROCESS,0,10);
  int lock=open(opt_hist,O_RDONLY);                             // stays open in the shell and its gzip
  for (int i=0; lock>=0 && flock(lock,LOCK_EX|LOCK_NB)!=0 && errno==EWOULDBLOCK; i++){ if (i==100) _exit(0); usleep(50000); }   // macOS lets go of a lock a moment after its owner has ended
  char *argv[CLEAN_MAX+5]={ (char*)"sh", (char*)"-c", (char*)STORE, (char*)"sh" }, **list=argv+4; int n=0;
  char dir[4400], old[16]="", week[16]; snprintf(dir,sizeof dir,"%s/stream",opt_hist);
  if (dated && opt_raw_days>0) raw_hour_of(now-(time_t)opt_raw_days*86400,old,sizeof old);
  struct stat sd; int went;
  if (lstat(dir,&sd)==0 && S_ISDIR(sd.st_mode)){                           // a link in its place: that folder is not ours to clean
    if (opt_raw_days>0 && (went=clean_bound(dir,raw_name,g_raw_hour,13,(long long)opt_raw_days*STREAM_DAY_MB<<20,LONG_MAX)))
      fprintf(stderr,"[pccd] the stream record was over its size (%d MB for %d day%s): the oldest %d hour%s went\n",
              opt_raw_days*STREAM_DAY_MB,opt_raw_days,opt_raw_days==1?"":"s",went,went==1?"":"s");
    n=clean_dir(dir,raw_name,13,old,"A",g_raw_hour,list,n);
  }
  snprintf(dir,sizeof dir,"%s/config-backups",opt_hist);
  if (lstat(dir,&sd)==0 && S_ISDIR(sd.st_mode) && (went=clean_bound(dir,cfg_backup_own,NULL,0,(long long)BACKUPS_MB<<20,BACKUPS_KEEP)))
    fprintf(stderr,"[pccd] config-backups keeps the newest %d copies of config.txt: the oldest %d went\n",BACKUPS_KEEP,went);
  if (dated){
    hist_day_of(now-(time_t)opt_retain*86400,old,sizeof old); hist_day_of(now-(time_t)HIST_GZ_AFTER*86400,week,sizeof week);
    n=clean_dir(opt_hist,hist_dayname,10,old,week,g_hist_day,list,n); }
  if (n && gzip_path()){ list[n]=NULL; execv("/bin/sh",argv); }
  _exit(0);
}
static void clean_when_due(void){
  if (!g_clean_due || g_clean_child) return;
  time_t now=time(NULL); int dated=date_ok(now); if (!dated && (g_date_wall>0 || !(g_clean_due&1))) return;
  clean_run(now,dated,0); g_clean_due = dated ? 0 : 2;              // no pulse yet: what is too old waits for one that confirms the date
}
static FILE *raw_file(double ms){
  if (!opt_hist || opt_raw_days<=0) return NULL;
  char hr[16], name[24]; raw_hour_of((time_t)(ms/1000.0),hr,sizeof hr); static char held[1<<16];   // a second of lines, written at once. Without it musl takes 1 KB
  if (!hr[0]) return NULL;
  if (g_rawf && !strcmp(hr,g_raw_hour)) return g_rawf;
  if (g_rawf){ fclose(g_rawf); g_rawf=NULL; }
  snprintf(name,sizeof name,"%s.nmea",hr);
  if (!(g_rawf=rec_append("stream",name))) rec_failed(errno);
  else { setvbuf(g_rawf,held,_IOFBF,sizeof held); snprintf(g_raw_hour,sizeof g_raw_hour,"%s",hr); g_clean_due=3; }
  return g_rawf;
}
static void raw_flush(void){ if (g_rawf) rec_flush(g_rawf); }
// One line into the stream at time `ms` (tx: a command written to the clock). Flushed about once a
// second, so at most a second is lost if the process dies.
static void raw_line_at(double ms, const char *line, int tx){
  FILE *f=raw_file(ms); if (!f) return;
  int n=(int)strcspn(line,"\r\n");
  fprintf(f,"%.0f %s%.*s\n",ms,tx?"> ":"",n,line);
  if (fabs(ms-g_raw_flushed)<1000.0) return;                   // fabs: the date can go back
  rec_flush(f); g_raw_flushed=ms;
  struct stat st; if (fstat(fileno(f),&st)==0 && !st.st_nlink){ fclose(f); g_rawf=NULL; }   // the file has been removed: the next line begins it again
}
static void raw_line(const char *line, int tx){ raw_line_at(wall_ms(),line,tx); }
// Stream the window [from,to] (epoch s) to a client: as recorded (series=stream), or as plain NMEA with
// the stamps and commands stripped (strip, format=nmea).
static int write_all(int fd, const char *b, size_t n);
static void raw_export(int fd, double from, double to, int strip){
  raw_flush();
  size_t cap=65536, o=0; char *buf=malloc(cap); if (!buf) return;
  int dead=0;
  for (time_t h=(time_t)from-((time_t)from%3600); h<=(time_t)to && !dead; h+=3600){
    char hr[16], p[4500]; raw_hour_of(h,hr,sizeof hr);
    snprintf(p,sizeof p,"%s/stream/%s.nmea",opt_hist,hr);
    int piped; FILE *fp=open_maybe_gz(p,&piped); if (!fp) continue;
    char ln[1024];
    while (fgets(ln,sizeof ln,fp)){
      double ms=atof(ln); if (!(ms>=from*1000.0 && ms<=to*1000.0)) continue;
      const char *body=strchr(ln,' '); if (!body) continue; body++;
      if (strip && body[0]=='>') continue;                      // commands are not NMEA
      const char *out=strip?body:ln; size_t sl=strcspn(out,"\r\n");
      if (o+sl+2>cap){ if (write_all(fd,buf,o)!=0){ dead=1; break; } o=0; }
      memcpy(buf+o,out,sl); o+=sl; buf[o++]= '\n';
    }
    hist_close_day(fp,piped);
  }
  if (!dead && o) write_all(fd,buf,o);
  free(buf);
}

// GET /history?series=timing|sky|sats|pos&from=E&to=E&points=N  →  decimated CSV (server-side min/max/mean
// buckets, so a 90-day chart is one small response). series=sats is the per-satellite record for the
// app's trails: each bucket's first S row, its satellite list passed through as `t,<TKprn:az:el:cn0;…>`.
// series=pos is the P rows the same way: `t,lat,lon,alt,hdop,pdop,vdop,fix,used`, one per bucket.
// Returns a malloc'd body; caller frees.
// Exact-key query-param lookup (…&key=VALUE…). strstr-on-the-whole-string matches substrings — `?min=5`
// would hijack an `n=` probe — so compare each token's key up to '=' against the exact key.
static const char *qval(const char *qs, const char *key){
  if (!qs) return NULL;
  size_t kl=strlen(key);
  for (const char *p=qs; p && *p; ){
    if (!strncmp(p,key,kl) && p[kl]=='=') return p+kl+1;
    const char *amp=strchr(p,'&'); if(!amp) break; p=amp+1;
  }
  return NULL;
}
// Pass-through readout: the first row of type `typ` in each bucket, its payload (the text after `skip`
// commas) re-emitted behind the row's epoch. sats (S rows -> `t,<sat list>`) and pos (P rows ->
// `t,lat,lon,...`) both decimate this way, since neither aggregates into a mean sensibly. A file is not always in
// the order of time (the computer's date was wrong, and was set), so each bucket has a place of its own.
static char *hist_pass(char typ, int skip, const char *hdr, double from, double to, long points, size_t *blen){
  char **row=calloc((size_t)points,sizeof *row), *out; if (!row) return NULL;
  size_t cap=strlen(hdr)+2, o=0;
  for (time_t d = (time_t)from - ((time_t)from % 86400); d <= (time_t)to; d += 86400){
    char day[16]; hist_day_of(d,day,sizeof day);
    int piped; FILE *fp=hist_open_day(day,&piped); if(!fp) continue;
    char ln[2048];
    while (fgets(ln,sizeof ln,fp)){
      if (ln[0]!=typ || ln[1]!=',') continue;
      double t=atof(ln+2); if (!(t>=from && t<=to)) continue;   // also a row whose time is no number
      long i=(long)((t-from)*points/(to-from)); if (i<0) i=0; if (i>=points) i=points-1;
      const char *s=ln; for (int k=0;k<skip && s;k++){ s=strchr(s,','); if(s) s++; }
      if (!s || row[i]) continue;
      size_t sl=strcspn(s,"\r\n"), n=sl+32;
      if ((row[i]=malloc(n))) cap += (size_t)snprintf(row[i],n,"%.0f,%.*s\n",t,(int)sl,s);
    }
    hist_close_day(fp,piped);
  }
  if ((out=malloc(cap))) o=(size_t)snprintf(out,cap,"%s\n",hdr);
  for (long i=0;i<points;i++) if (row[i]){ if (out) o+=(size_t)snprintf(out+o,cap-o,"%s",row[i]); free(row[i]); }
  free(row); if (out) *blen=o;
  return out;
}
static char *hist_query(const char *qs, size_t *blen){
  char series[8]="timing"; double from=0, to=(double)time(NULL); long points=800;
  char f[40];
  const char *p;
  if ((p=qval(qs,"series"))) { size_t n=0; while(p[n]&&p[n]!='&'&&n<7){series[n]=p[n];n++;} series[n]=0; }
  if ((p=qval(qs,"from")))   { snprintf(f,sizeof f,"%.30s",p); from=atof(f); }
  if ((p=qval(qs,"to")))     { snprintf(f,sizeof f,"%.30s",p); to=atof(f); }
  if ((p=qval(qs,"points"))) { points=atol(p); }
  // Clamp the scan window BEFORE the day loop: an unbounded/far-future `to` (or NaN) would spin the
  // per-day loop for ~1e13 passes and freeze this single-threaded stratum-1 daemon. Files older than
  // opt_retain are pruned anyway, so bounding to the retention window loses no data.
  if (!isfinite(from) || !isfinite(to)) return NULL;
  double nowt = (double)time(NULL);
  if (to > nowt + 86400) to = nowt + 86400;
  if (from <= 0) from = to - 21600;
  double span_max = (double)(opt_retain>0?opt_retain:400) * 86400.0;
  if (to - from > span_max) from = to - span_max;
  if (to<=from || to<0 || points<2) return NULL;
  if (points>4000) points=4000;
  if (!strcmp(series,"sats")) return hist_pass('S',5,"t,sats",from,to,points,blen);                       // past S,t,fix,used,hdop
  if (!strcmp(series,"pos"))  return hist_pass('P',2,"t,lat,lon,alt,hdop,pdop,vdop,fix,used",from,to,points,blen);   // past P,t
  if (!strcmp(series,"phase")) return hist_pass('C',2,"t,dwt_ticks,residual_ns",from,to,points,blen);              // past C,t
  int sky = !strcmp(series,"sky");
  typedef struct { double mn,mx,sum,jit,ppm,tmp,hdop,cn0s; int n,fix,used,sats,cn0mx; } B;
  B *b = calloc(points,sizeof(B)); if(!b) return NULL;
  for (long i=0;i<points;i++){ b[i].mn=1e99; b[i].mx=-1e99; }
  for (time_t d = (time_t)from - ((time_t)from % 86400); d <= (time_t)to; d += 86400){
    char day[16]; hist_day_of(d,day,sizeof day);
    int piped; FILE *fp=hist_open_day(day,&piped); if(!fp) continue;
    char ln[2048];
    while (fgets(ln,sizeof ln,fp)){
      double t; char typ=ln[0];
      if (ln[1]!=',' ) continue;
      t=atof(ln+2); if (!(t>=from && t<=to)) continue;
      long i=(long)((t-from)*points/(to-from)); if(i<0)i=0; if(i>=points)i=points-1;
      if (typ=='T' && !sky){
        double off,jit,ppm,tmp;
        if (sscanf(ln,"T,%*f,%lf,%lf,%lf,%lf",&off,&jit,&ppm,&tmp)!=4) continue;
        if (off<b[i].mn) b[i].mn=off;
        if (off>b[i].mx) b[i].mx=off;
        b[i].sum+=off; b[i].jit=jit; b[i].ppm=ppm; b[i].tmp=tmp; b[i].n++;
      } else if (typ=='S' && sky){
        int fx,used; double hd;
        if (sscanf(ln,"S,%*f,%d,%d,%lf,",&fx,&used,&hd)!=3) continue;
        b[i].fix=fx; b[i].used=used; b[i].hdop=hd; b[i].n++;
        b[i].sats=0; b[i].cn0s=0; b[i].cn0mx=0;
        const char *s=ln; for(int k=0;k<5;k++){ s=strchr(s,','); if(!s)break; s++; }
        int ncn=0;
        while (s && *s && *s!='\n'){
          const char *c1=strchr(s,':'), *c2=c1?strchr(c1+1,':'):0, *c3=c2?strchr(c2+1,':'):0;
          if(!c3) break;
          int cn=atoi(c3+1);
          b[i].sats++;
          if (cn>0){ b[i].cn0s+=cn; ncn++; if(cn>b[i].cn0mx)b[i].cn0mx=cn; }
          s=strchr(c3,';'); if(s)s++;
        }
        if (ncn) b[i].cn0s/=ncn;
      }
    }
    hist_close_day(fp,piped);
  }
  size_t cap = points*100 + 128;
  char *out = malloc(cap); if(!out){ free(b); return NULL; }
  size_t o=0;
  o += snprintf(out+o,cap-o, sky ? "t,fix,used,hdop,nsats,cn0_mean,cn0_max\n"
                                 : "t,off_min,off_max,off_mean,jit,ppm,temp\n");
  for (long i=0;i<points;i++){
    if (!b[i].n) continue;
    double t = from + (i+0.5)*(to-from)/points;
    // snprintf returns the would-be length; if a row (device-supplied temp/ppm can be wide) exceeds the
    // remaining space, STOP before advancing `o` past cap — else *blen=o drives an OOB heap read.
    int r = sky ? snprintf(out+o,cap-o,"%.0f,%d,%d,%.2f,%d,%.1f,%d\n",
                           t,b[i].fix,b[i].used,b[i].hdop,b[i].sats,b[i].cn0s,b[i].cn0mx)
                : snprintf(out+o,cap-o,"%.0f,%.1f,%.1f,%.1f,%.1f,%.3f,%.1f\n",
                           t,b[i].mn,b[i].mx,b[i].sum/b[i].n,b[i].jit,b[i].ppm,b[i].tmp);
    if (r < 0 || (size_t)r >= cap-o) break;
    o += (size_t)r;
  }
  free(b); *blen=o; return out;
}
// history summary for /health: {"from":"YYYY-MM-DD","days":N,"bytes":B,"retain":R} into out (or "null").
// retain = the -R window in days: the app states it beside what is on disk, so the two never disagree.
static void hist_summary(char *out, size_t cap){
  if (!opt_hist){ snprintf(out,cap,"null"); return; }
  DIR *d=opendir(opt_hist);
  if (!d){ snprintf(out,cap,"null"); return; }
  struct dirent *e; char first[16]=""; int days=0; long long bytes=0;
  while ((e=readdir(d))){
    int k=hist_dayname(e->d_name); if (!k) continue;
    char p[4400]; struct stat st;
    if (k==2){ snprintf(p,sizeof p,"%s/%.10s.log",opt_hist,e->d_name); if (stat(p,&st)==0) continue; }   // mid-compression: the .log counts
    days++;
    if (!first[0] || strncmp(e->d_name,first,10)<0) snprintf(first,sizeof first,"%.10s",e->d_name);
    snprintf(p,sizeof p,"%s/%s",opt_hist,e->d_name);
    if (stat(p,&st)==0) bytes += st.st_size;                    // on disk, so compressed days count compressed
  }
  closedir(d);
  // The full stream beside it: first hour, hours on disk, bytes, retention in days.
  char sfirst[16]=""; int hours=0; long long sbytes=0; char rdir[4400]; snprintf(rdir,sizeof rdir,"%s/stream",opt_hist);
  DIR *rd = opt_raw_days>0 ? opendir(rdir) : NULL;
  if (rd){ struct dirent *re; while ((re=readdir(rd))){ if (!raw_name(re->d_name)) continue; hours++;
      if (!sfirst[0] || strncmp(re->d_name,sfirst,13)<0) snprintf(sfirst,sizeof sfirst,"%.13s",re->d_name);
      char p[4700]; struct stat st; snprintf(p,sizeof p,"%s/%s",rdir,re->d_name); if (stat(p,&st)==0) sbytes+=st.st_size; }
    closedir(rd); }
  char stream[160];
  if (hours) snprintf(stream,sizeof stream,",\"stream\":{\"from\":\"%s\",\"hours\":%d,\"bytes\":%lld,\"retain\":%d}",sfirst,hours,sbytes,opt_raw_days);
  else stream[0]=0;
  if (!days) snprintf(out,cap,"null");
  else snprintf(out,cap,"{\"from\":\"%s\",\"days\":%d,\"bytes\":%lld,\"retain\":%d%s}",first,days,bytes,opt_retain,stream);
}

// Where the recorder lives when -H isn't given: the OS's place for a daemon's state, not next to the
// binary (an install dir is replaced on upgrade and removed on uninstall; data outlives both).
//   macOS  root /Library/Application Support/Precision Clock Companion/pccd/history      user ~/Library/Application Support/Precision Clock Companion/pccd/history
//   Linux  $STATE_DIRECTORY/history (systemd StateDirectory=pcc), else root /var/lib/pcc/history,
//          else ${XDG_STATE_HOME:-~/.local/state}/pcc/history
static int hist_dir_for(int mac, int root, const char *state, const char *xdg, const char *home, char *out, size_t cap){
  if (mac){
    if (root){ snprintf(out,cap,"/Library/Application Support/Precision Clock Companion/pccd/history"); return 0; }
    if (home && *home){ snprintf(out,cap,"%s/Library/Application Support/Precision Clock Companion/pccd/history",home); return 0; }
    return -1;
  }
  if (state && *state){ size_t n=strcspn(state,":"); snprintf(out,cap,"%.*s/history",(int)n,state); return 0; }  // first of a list
  if (root){ snprintf(out,cap,"/var/lib/pcc/history"); return 0; }
  if (xdg && *xdg){ snprintf(out,cap,"%s/pcc/history",xdg); return 0; }
  if (home && *home){ snprintf(out,cap,"%s/.local/state/pcc/history",home); return 0; }
  return -1;
}
static int mkdir_p(const char *path){
  char p[4400]; snprintf(p,sizeof p,"%s",path);
  for (char *c=p+1; *c; c++) if (*c=='/'){ *c=0; if (mkdir(p,0755)!=0 && errno!=EEXIST) return -1; *c='/'; }
  return (mkdir(p,0755)==0 || errno==EEXIST) ? 0 : -1;
}
// The recordings say where this computer is, so other accounts do not get to read them. As a service (root)
// they are for root and the folder's group, which on macOS is admin. Run by hand they are for that user
// alone: every account on a Mac is in the group "staff". New files get this from the umask set in main().
static int rec_mode(int root, int dir){ return root ? (dir?0750:0640) : (dir?0700:0600); }
static void rec_close(const char *path, int dir){
  struct stat st; mode_t want=(mode_t)rec_mode(geteuid()==0,dir);
  if (lstat(path,&st)==0 && (dir ? S_ISDIR(st.st_mode) : S_ISREG(st.st_mode)) && (st.st_mode & 0777 & ~want)) chmod(path, st.st_mode & want);
}
static int cfg_backup_name(const char *n){ size_t l=strlen(n); return l>11 && !strncmp(n,"config-",7) && !strcmp(n+l-4,".txt"); }
// Close what an older pccd left open: files that are the recorder's by name, and its own folders. `own` is
// 0 for a folder chosen with -H, which keeps its mode.
static void hist_secure(int own){
  static const char *sub[] = { "", "/stream", "/config-backups" };
  for (int i=0;i<3;i++){
    char dir[4400]; snprintf(dir,sizeof dir,"%s%s",opt_hist,sub[i]);
    DIR *d=opendir(dir); if (!d) continue;
    struct dirent *e;
    while ((e=readdir(d))){
      if (!(i==0 ? hist_dayname(e->d_name) : i==1 ? raw_name(e->d_name) : cfg_backup_name(e->d_name))) continue;
      char p[4700]; snprintf(p,sizeof p,"%s/%s",dir,e->d_name); rec_close(p,0);
    }
    closedir(d);
    if (i || own) rec_close(dir,1);
  }
}
// One-time move of the day files from the pre-0.9 place (history/ next to the binary). A name already
// at the destination stays where it is. Same volume: rename. Across volumes: copy, then unlink.
static int hist_migrate(const char *from, const char *to){
  DIR *d=opendir(from); if (!d) return 0;
  int moved=0; struct dirent *e;
  while ((e=readdir(d))){
    if (!hist_dayname(e->d_name)) continue;
    char a[4400], b[4400]; struct stat st;
    snprintf(a,sizeof a,"%s/%s",from,e->d_name); snprintf(b,sizeof b,"%s/%s",to,e->d_name);
    if (lstat(a,&st)!=0 || !S_ISREG(st.st_mode)) continue;        // a link with the name of a day file is not one
    if (lstat(b,&st)==0) continue;
    if (rename(a,b)==0){ moved++; continue; }
    if (errno!=EXDEV) continue;
    FILE *in=fopen(a,"rb"), *out=in?fopen(b,"wb"):NULL; int ok=in&&out;
    char buf[65536]; size_t r;
    while (ok && (r=fread(buf,1,sizeof buf,in))>0) if (fwrite(buf,1,r,out)!=r) ok=0;
    if (in) fclose(in);
    if (out && fclose(out)!=0) ok=0;
    if (ok){ unlink(a); moved++; } else unlink(b);
  }
  closedir(d);
  rmdir(from);                                                  // only if now empty
  return moved;
}

// What every child process does first. A child keeps only what it needs: not the port, the listener or
// another tab's socket (a tab the loop closes would stay open for as long as the child runs).
static int g_lock = -1;                      // one writer to the clock's drive at a time: drive_lock()
static void child_init(int keep){
  signal(SIGTERM,SIG_DFL); signal(SIGINT,SIG_DFL);           // a stop request ends this one at once
  for (int fd=3; fd<1024; fd++) if (fd!=keep && fd!=g_lock) close(fd);
  g_rawf=NULL; g_histf=NULL;                                 // their fds are gone here; the parent still owns them
}

// ---- the clock's drive ----------------------------------------------------------------------------
// The Mk IV also enumerates as a USB drive (volume CLOCK) holding config.txt and, from firmware 0.0.5,
// SETTINGS.BIN. The host mounts it; the daemon finds the mount and serves the files on GET /drive, so
// the app reads the clock's real config with no file picker, in any browser, and writes config.txt
// back on POST /drive, origin-gated like the WebSocket.
// It is the clock's own drive or none: a FAT volume on the clock's USB device, wherever it is mounted.
// Any disk image can be named CLOCK.
// The loop looks every 5 s, since the volume comes and goes with the clock. It asks the mount table and the
// USB tree only: a volume that has stopped answering holds whoever opens it. A child process does that.
typedef struct { char mp[1024], dev[256]; } Vol;
static Vol  g_vol;                           // the clock's volume in the mount table
static char g_drive[1024] = "";              // its mount point once config.txt has been seen there; "" = no drive
static char g_drive_err[160] = "";           // it is mounted, but this process can't use it: why
static int  g_drive_child = 0;               // the child that is looking into it
static int  g_drive_skip = 0;                // ...whose answer no longer counts: the volume changed meanwhile
static int  g_cfg_ask = 1;                   // ask the clock for its menu choices at the next chance (config sync, below)
static int exe_realpath(char *out, size_t cap);   // defined with the self-update helpers; the hint names the binary
#ifdef __APPLE__
static int fat_volumes(Vol *v, int max){
  struct statfs *m; int n=getmntinfo(&m,MNT_NOWAIT), k=0;      // NOWAIT: what the kernel knows; no volume is asked
  for (int i=0;i<n && k<max;i++) if (!strcmp(m[i].f_fstypename,"msdos")){
    snprintf(v[k].mp,sizeof v[k].mp,"%s",m[i].f_mntonname); snprintf(v[k].dev,sizeof v[k].dev,"%s",m[i].f_mntfromname); k++; }
  return k;
}
static int volume_is_clock(const char *dev){
  if (strncmp(dev,"/dev/",5)) return 0;
  io_service_t s=IOServiceGetMatchingService(kIOMainPortDefault,IOBSDNameMatching(kIOMainPortDefault,0,dev+5));
  if (!s) return 0;
  int ok = usb_prop(s,CFSTR("idVendor"))==CLOCK_VID && usb_prop(s,CFSTR("idProduct"))==CLOCK_PID;
  IOObjectRelease(s); return ok;
}
#else
static int fat_volumes(Vol *v, int max){
  FILE *m=fopen("/proc/mounts","r"); if (!m) return 0;
  char *ln=NULL; size_t cap=0; int k=0;
  while (k<max && getline(&ln,&cap,m)>0){
    // Whoever makes a mount picks its name, and any account may make some. A name that is too long is no name of ours:
    // cut to fit, its rest would pass for the folder and the type.
    char *at=ln, *dev=strsep(&at," "), *mp=strsep(&at," "), *type=strsep(&at," ");
    if (!type || (strcmp(type,"vfat") && strcmp(type,"msdos")) || strlen(dev)>=sizeof v[k].dev || strlen(mp)>=sizeof v[k].mp) continue;
    strcpy(v[k].dev,dev); strcpy(v[k].mp,mp);
    // /proc/mounts escapes space, tab, newline and backslash as \040 \011 \012 \134 — unescape
    char *w=v[k].mp; for (const char *r=v[k].mp; *r; ){
      if (r[0]=='\\' && r[1]>='0'&&r[1]<='7' && r[2]>='0'&&r[2]<='7' && r[3]>='0'&&r[3]<='7'){ *w++=(char)(((r[1]-'0')<<6)|((r[2]-'0')<<3)|(r[3]-'0')); r+=4; }
      else *w++=*r++; }
    *w=0; k++;
  }
  free(ln); fclose(m); return k;
}
static int volume_is_clock(const char *dev){
  char real[4096], sys[4200];
  if (!realpath(dev,real) || strncmp(real,"/dev/",5)) return 0;
  snprintf(sys,sizeof sys,"/sys/class/block/%s",real+5);
  long v,p; return sys_usb(sys,&v,&p) && v==CLOCK_VID && p==CLOCK_PID;
}
#endif
static int same_vol(const Vol *a, const Vol *b){ return !strcmp(a->mp,b->mp) && !strcmp(a->dev,b->dev); }
static int clock_volume(Vol *out){
  static Vol v[32]; int n=fat_volumes(v,32);
  for (int i=0;i<n;i++) if (same_vol(&v[i],&g_vol)){ *out=v[i]; return 1; }        // still the one we know
  for (int i=0;i<n;i++) if (volume_is_clock(v[i].dev)){ *out=v[i]; return 1; }
  return 0;
}
// A file in the root of a drive, by name in any letter case (FAT volumes answer CONFIG.TXT or config.txt).
// Regular files only: a link is not one. 0 and its path, or errno.
static int drive_find(const char *dir, const char *want, char *out, size_t cap){
  DIR *d=opendir(dir); if (!d) return errno;
  struct dirent *e; struct stat st; int r=ENOENT;
  while (r && (e=readdir(d))) if (!strcasecmp(e->d_name,want)){
    snprintf(out,cap,"%s/%s",dir,e->d_name);
    if (lstat(out,&st)==0 && S_ISREG(st.st_mode)) r=0; }
  closedir(d); return r;
}
#define DRIVE_NO_CONFIG 255                  // the child's exit status: 0, errno, or this
static void drive_scan(void){
  Vol v; memset(&v,0,sizeof v);
  const char *ov=getenv("PCCD_DRIVE");       // dev/test: any folder
  if (ov && *ov) snprintf(v.mp,sizeof v.mp,"%s",ov); else clock_volume(&v);
  if (!same_vol(&v,&g_vol)){                 // it came, it went, or it came back elsewhere
    if (g_drive[0]) fprintf(stderr,"[pccd] clock drive unmounted\n");
    g_vol=v; g_drive[0]=g_drive_err[0]=0; g_drive_skip=g_drive_child;
  }
  if (!v.mp[0] || g_drive[0] || g_drive_child) return;
  pid_t k=fork();
  if (k>0) g_drive_child=k;
  if (k) return;
  child_init(-1);
  char f[1400]; int e=drive_find(v.mp,"config.txt",f,sizeof f);
  _exit(e==ENOENT ? DRIVE_NO_CONFIG : e);
}
static void drive_probed(int e){
  if (!e){
    snprintf(g_drive,sizeof g_drive,"%s",g_vol.mp); g_drive_err[0]=0;
    g_cfg_ask = 1;                           // the drive is here: ask the clock for its menu choices
    fprintf(stderr,"[pccd] clock drive mounted at %s — config.txt served on /drive\n",g_drive); return;
  }
  const char *why = e==DRIVE_NO_CONFIG ? "readable, no config.txt" : strerror(e);
  if (!strcmp(why,g_drive_err)) return;      // said already; the next look is in 5 s
  snprintf(g_drive_err,sizeof g_drive_err,"%s",why);
  fprintf(stderr,"[pccd] %s is mounted but this process cannot use it: %s\n",g_vol.mp,why);
#ifdef __APPLE__
  // Mounted, yet unreadable from here, is the usual failure for a launchd daemon: macOS gates removable
  // volumes per process (TCC) and FSKit volumes per login session.
  if (e==EPERM || e==EACCES){
    char self[4096]="pccd"; exe_realpath(self,sizeof self);
    fprintf(stderr,"[pccd]   macOS privacy control. The app's READ CLOCK DRIVE reads it. Optional: to have pccd serve it, give %s Full Disk Access and restart pccd.\n",self);
  } else if (e!=DRIVE_NO_CONFIG)
    fprintf(stderr,"[pccd]   the volume may be visible only to the login session that mounted it. The app's READ CLOCK DRIVE reads it itself.\n");
#endif
}
// Resolve a requested root-level file name to its on-disk path. Root only: no '/', no '..', no hidden
// files, 64 chars at most.
static int drive_resolve(const char *want, char *out, size_t cap){
  if (!g_drive[0] || !want[0] || want[0]=='.' || strlen(want)>64 || strchr(want,'/') || strchr(want,'\\')) return -1;
  return drive_find(g_drive,want,out,cap)==0 ? 0 : -1;
}
// A whole file of the drive, 4 MB at most. NULL when it isn't a regular file or doesn't read to its end.
static char *drive_read(const char *path, size_t *n, struct stat *st){
  int fd=open(path,O_RDONLY|O_NOFOLLOW|O_NONBLOCK); char *b=NULL; *n=0;
  if (fd>=0 && fstat(fd,st)==0 && S_ISREG(st->st_mode) && st->st_size<=4*1024*1024 && (b=malloc((size_t)st->st_size+1))){
    while (*n<(size_t)st->st_size){ ssize_t r=read(fd,b+*n,(size_t)st->st_size-*n); if (r<=0) break; *n+=(size_t)r; }
    if (*n==(size_t)st->st_size) b[*n]=0; else { free(b); b=NULL; }
  }
  if (fd>=0) close(fd);
  return b;
}
// Writing config.txt, for a save from the app or for the clock's menu choices. Always in a child, one at a
// time: the two may come together, and each starts from what the other left. The lock is on a file without a
// name that every child inherits; the system lets go of it when the child ends.
static void drive_lock(void){
  struct flock l; memset(&l,0,sizeof l); l.l_type=F_WRLCK; l.l_whence=SEEK_SET;
  while (g_lock>=0 && fcntl(g_lock,F_SETLKW,&l)<0 && errno==EINTR){}
}
// Before this program ends or an update takes its place: a config.txt that is being written is finished first.
// Five seconds at most; launchd ends our children with us.
static void drive_wait(void){
  for (int i=0; i<250 && g_lock>=0; i++){
    struct flock l; memset(&l,0,sizeof l); l.l_type=F_WRLCK; l.l_whence=SEEK_SET;
    if (fcntl(g_lock,F_GETLK,&l)<0 || l.l_type==F_UNLCK) return;
    struct timespec ts={0,20*1000*1000}; nanosleep(&ts,NULL);
  }
}
static int fd_put(int fd, const char *text, size_t n){          // all of it, to the disk, and closed. 0, or errno
  int e = (write_all(fd,text,n)!=0 || fsync(fd)!=0) ? (errno?errno:EIO) : 0;
  if (close(fd)!=0 && !e) e=errno;
  return e;
}
static int drive_put(const char *path, int how, const char *text, size_t n){
  int fd=open(path,O_WRONLY|O_NOFOLLOW|how,0644); return fd<0 ? errno : fd_put(fd,text,n);
}
static int cfg_backup(const char *old, size_t n){                // 1 when it is kept
  if (!opt_hist) return 0;
  char name[64], when[32]; time_t now=time(NULL); struct tm tmv; localtime_r(&now,&tmv);
  strftime(when,sizeof when,"%Y%m%d-%H%M%S",&tmv);
  int e=EEXIST;
  for (int i=1; i<100 && e==EEXIST; i++){                      // two saves in one second: two backups
    char nr[8]=""; if (i>1) snprintf(nr,sizeof nr,"-%d",i);
    snprintf(name,sizeof name,"config-%s%s.txt",when,nr);
    int fd=rec_fd("config-backups",name,O_EXCL);
    e = fd<0 ? errno : fd_put(fd,old,n);
  }
  if (e) fprintf(stderr,"[pccd] config.txt was not backed up: %s\n",strerror(e));
  return !e;
}
// `text` in place of config.txt (`old`), which is kept in config-backups/: `*kept` says whether it is. The new file
// is written beside it and swapped in, so the clock never sees half of one; without room for it, the old one stays.
// 0, or errno.
static int cfg_store(const char *full, const char *old, size_t on, const char *text, size_t n, int *kept){
  signal(SIGTERM,SIG_IGN); signal(SIGINT,SIG_IGN);             // a stop request waits for this: here, and in drive_wait()
  *kept=cfg_backup(old,on);
  char tmp[1400]; snprintf(tmp,sizeof tmp,"%s/config.txt.pccd-new",g_drive);
  unlink(tmp);                                                 // left by a write that was cut short
  int e=drive_put(tmp,O_CREAT|O_EXCL,text,n);
  if (e){ unlink(tmp); return e; }
  if (rename(tmp,full)!=0){                                    // the FAT driver refused the swap: write in place
    unlink(tmp);
    if ((e=drive_put(full,O_TRUNC,text,n))) drive_put(full,O_TRUNC,old,on);
  }
  int d=open(g_drive,O_RDONLY); if (d>=0){ fsync(d); close(d); }   // the drive's list of names, too
  return e;
}
// Minimal JSON string escape (quotes, backslashes, control bytes) for paths and file names.
static void json_esc(char *out, size_t cap, const char *in){
  size_t o=0;
  for (; *in && o+6<cap; in++){
    unsigned char ch=(unsigned char)*in;
    if (ch=='"' || ch=='\\'){ out[o++]='\\'; out[o++]=(char)ch; }
    else if (ch<0x20){ o+=(size_t)snprintf(out+o,cap-o,"\\u%04x",ch); }
    else out[o++]=(char)ch;
  }
  out[o]=0;
}
// GET /drive (no file): {"mounted":"<path>"|null,"files":[{name,size,mtime},...]} — the root listing.
static void drive_list_json(char *out, size_t cap){
  if (!g_drive[0]){ snprintf(out,cap,"{\"mounted\":null,\"files\":[]}"); return; }
  char esc[2100]; json_esc(esc,sizeof esc,g_drive);
  size_t o=(size_t)snprintf(out,cap,"{\"mounted\":\"%s\",\"files\":[",esc);
  size_t first=o; DIR *d=opendir(g_drive);
  if (d){
    struct dirent *e;
    while ((e=readdir(d))){
      if (e->d_name[0]=='.') continue;
      char p[2100], en[1600], one[1700]; struct stat st;
      snprintf(p,sizeof p,"%s/%s",g_drive,e->d_name);
      if (lstat(p,&st)!=0 || !S_ISREG(st.st_mode)) continue;
      json_esc(en,sizeof en,e->d_name);
      int n=snprintf(one,sizeof one,"%s{\"name\":\"%s\",\"size\":%lld,\"mtime\":%lld}",o>first?",":"",en,(long long)st.st_size,(long long)st.st_mtime);
      if (n<0 || n>=(int)sizeof one || o+(size_t)n+3>cap) break;   // no room: the list ends with a whole entry
      memcpy(out+o,one,(size_t)n); o+=(size_t)n;
    }
    closedir(d);
  }
  snprintf(out+o,cap-o,"]}");
}

static void pf_emit_chrony(double wall, double off){
  if (!opt_dry) chrony_send(wall,off);
  hist_T(wall,off);                        // the flight recorder logs exactly what steers chrony
  if (opt_verb || opt_dry)
    fprintf(stderr,"[pccd] avg%d offset=%+11.6fs (trimmed mean %s chrony)%s\n",
            PF_AGG, off, (g_chrony>=0&&!opt_dry)?"->":"-x", opt_dry?"  [dry]":"");
}

// ---- SHA-1 (for the RFC 6455 handshake, and to tell one config.txt from another — NOT for security) ---
// Self-contained so Linux needs no OpenSSL and macOS no CommonCrypto: one code path, both platforms.
// Verified against the RFC 3174 vectors and the RFC 6455 handshake vector by `pccd -t`.
static void sha1(const unsigned char *msg, size_t len, unsigned char out[20]){
  uint32_t h[5]={0x67452301,0xEFCDAB89,0x98BADCFE,0x10325476,0xC3D2E1F0};
  uint64_t bits=(uint64_t)len*8;
  size_t padded=((len+8)/64+1)*64;
  unsigned char blk[64];
  for (size_t base=0;base<padded;base+=64){
    for (int i=0;i<64;i++){
      size_t j=base+i;
      blk[i] = j<len ? msg[j] : (j==len ? 0x80 : (j>=padded-8 ? (unsigned char)(bits>>(8*(padded-1-j))) : 0));
    }
    uint32_t w[80];
    for (int i=0;i<16;i++) w[i]=((uint32_t)blk[4*i]<<24)|((uint32_t)blk[4*i+1]<<16)|((uint32_t)blk[4*i+2]<<8)|blk[4*i+3];
    for (int i=16;i<80;i++){ uint32_t x=w[i-3]^w[i-8]^w[i-14]^w[i-16]; w[i]=(x<<1)|(x>>31); }
    uint32_t a=h[0],b=h[1],c=h[2],d=h[3],e=h[4];
    for (int i=0;i<80;i++){
      uint32_t f,k;
      if (i<20){ f=(b&c)|((~b)&d); k=0x5A827999; }
      else if (i<40){ f=b^c^d; k=0x6ED9EBA1; }
      else if (i<60){ f=(b&c)|(b&d)|(c&d); k=0x8F1BBCDC; }
      else { f=b^c^d; k=0xCA62C1D6; }
      uint32_t t=((a<<5)|(a>>27))+f+e+k+w[i];
      e=d; d=c; c=(b<<30)|(b>>2); b=a; a=t;
    }
    h[0]+=a; h[1]+=b; h[2]+=c; h[3]+=d; h[4]+=e;
  }
  for (int i=0;i<5;i++){ out[4*i]=(unsigned char)(h[i]>>24); out[4*i+1]=(unsigned char)(h[i]>>16); out[4*i+2]=(unsigned char)(h[i]>>8); out[4*i+3]=(unsigned char)h[i]; }
}
static void sha1_hex(const char *b, size_t n, char out[41]){
  unsigned char h[20]; sha1((const unsigned char*)b,n,h);
  for (int i=0;i<20;i++) snprintf(out+2*i,3,"%02x",h[i]);
}

// ---- WebSocket / HTTP server (RFC 6455, text frames, localhost only) ------------------------------
// No client may hold the timing loop. Every client socket is non-blocking. What the loop sends itself is
// short and goes out in one call; a client with no room left for it has stopped reading, and is dropped.
// Everything else (files, the record, the clock's drive) is answered by a child process: respond_detached().
#define MAXCLI 128          // connections at one time: tabs and requests
#define MAXWS  64           // tabs among them, so a request always finds a place
#define MAXKID 40           // answers being written by child processes at one time
#define MAXBIG 32           // of them all but /health. A client that takes its answer slowly keeps the child that writes it
                            // (a trickle is not silence: READER_S does not end it), so one program can hold every one of
                            // these. Every client has the same address here, 127.0.0.1 or [::1], so no bound for each of
                            // them is possible. /health is a few KB, written at once whatever its client does: it cannot
                            // be held, and with the 8 places of its own the app always learns that pccd is here
#define MAXDRV 8            // of them from the clock's drive: one that has stopped answering keeps each of them
#ifndef READER_S            // shorter in a test
#define READER_S  30        // seconds in which a client takes nothing of its answer: then it is left
#define REQUEST_S 8         // seconds that a request may take to arrive
#define ANSWER_S  600       // seconds of a processor that an answer may take. A month of the stream takes under a minute
#endif
// ---- config.txt follows the clock's menu ($PMCFG) --------------------------------------------------
// A setting changed with the clock's own buttons is kept in SETTINGS.BIN, where config.txt cannot show
// it: the file says one thing and the clock runs another. Firmware from 2026-11 sends its menu choices
// as config.txt lines, after every saved change and when asked ("menu_export = on"):
//   $PMCFG,<gen>,<n>,<key>,<value>*CC   n counts from 1; an empty value means "no line for this key"
//   $PMCFG,<gen>,0,END,<count>*CC
// The daemon gives each key that value in config.txt on the clock's drive. The clock then reads the
// file, finds the line new or changed, and drops its stored choice: the file becomes the one record.
// A set that would leave the file as it is writes nothing. The write happens in a detached child (a
// FAT write with fsync takes tens of milliseconds, and the timing loop must not wait for it), the old
// file is kept under <history>/config-backups, and a comment line records the sync:
//   # synced 2026-11-12 08:45: 2 settings from the clock's menu (pccd)
// --no-config-sync turns it off. Older firmware never sends $PMCFG and ignores the request.
#define CFGS_MAX 96
#define CFG_MARK "# synced"
typedef struct { char key[40]; char val[24]; } CfgItem;
static int opt_cfgsync = 1;
static struct { long gen; int n, open; CfgItem it[CFGS_MAX]; } g_cfgset;

// A config.txt line's key as the clock reads it: spaces dropped, lower case. "" for a comment, a
// blank line, or a line with no '='. (The clock takes '#' or ';' as a comment where the line starts.)
static void cfg_line_key(const char *l, size_t n, char *out, size_t cap){
  size_t i=0, o=0; out[0]=0;
  while (i<n && l[i]==' ') i++;
  if (i<n && (l[i]=='#' || l[i]==';')) return;
  const char *eq=memchr(l,'=',n); if (!eq) return;
  for (const char *p=l; p<eq && o+1<cap; p++) if (*p!=' ') out[o++]=(char)tolower((unsigned char)*p);
  out[o]=0;
}
static void cfg_line_val(const char *l, size_t n, char *out, size_t cap){
  size_t o=0; out[0]=0;
  const char *eq=memchr(l,'=',n); if (!eq) return;
  for (const char *p=eq+1; p<l+n && o+1<cap; p++) if (*p!=' ' && *p!='\r' && *p!='\n') out[o++]=*p;
  out[o]=0;
}
// A sync line: the one that pccd writes (cfg_sync_apply), or the clock's own ("# synced 2026-11-12 08:45 by the
// clock", config_write in the firmware). It has the date and the time, and one of these two endings. Any other
// comment that begins "# synced" was written by the owner of the file.
static int cfg_is_mark(const char *l, size_t n){
  static const char shape[]="dddd-dd-dd dd:dd", clk[]=" by the clock", ours[]=" from the clock's menu (pccd)";
  size_t m=strlen(CFG_MARK), sh=sizeof shape-1;
  while (n && (l[n-1]=='\n' || l[n-1]=='\r' || l[n-1]==' ')) n--;
  if (n<m+1+sh || strncmp(l,CFG_MARK,m) || l[m]!=' ') return 0;
  for (size_t i=0;i<sh;i++){ char c=l[m+1+i]; if (shape[i]=='d' ? !isdigit((unsigned char)c) : c!=shape[i]) return 0; }
  const char *t=l+m+1+sh; size_t tn=n-(m+1+sh);
  if (tn==sizeof clk-1 && !memcmp(t,clk,tn)) return 1;
  return tn>sizeof ours && t[0]==':' && isdigit((unsigned char)t[2]) && !memcmp(t+tn-(sizeof ours-1),ours,sizeof ours-1);
}
// Give each item's key its value in a config.txt. The first line for a key is rewritten in place and
// keeps its position; later lines for the same key go; a key with no line gets one at the end; an
// empty value removes the key's lines. Comments, blank lines and every other key are left byte for
// byte. A note after the value of a rewritten line ("page_ms = 2000   # how long") is kept, on a line of
// its own above the setting: the clock takes all that follows the '=' as the value, so behind a word a
// note would spoil the value that pccd writes. Returns 1 with the new text in *out (malloc'd) when
// anything changed, and then the old sync lines are replaced by `marker`; returns 0, *out NULL, when
// the file already says all of it.
static int cfg_upsert(const char *in, size_t n, const CfgItem *it, int ni, const char *marker, char **out, size_t *outn){
  *out=NULL; *outn=0;
  if (ni<=0 || ni>CFGS_MAX) return 0;
  const char *eol = (n>=2 && memmem(in,n,"\r\n",2)) ? "\r\n" : "\n";
  size_t cap = n + (size_t)ni*84 + strlen(marker) + 16, o=0;
  char *b=malloc(cap); if (!b) return 0;
  char used[CFGS_MAX]; memset(used,0,sizeof used);
  int changed=0;
  for (size_t i=0;i<n;){
    const char *nl=memchr(in+i,'\n',n-i);
    size_t ll = nl ? (size_t)(nl-(in+i))+1 : n-i;          // the line with its line ending
    const char *l=in+i; i+=ll;
    if (cfg_is_mark(l,ll)) continue;                       // the old sync line
    char key[64]; cfg_line_key(l,ll,key,sizeof key);
    int j=-1;
    if (key[0]) for (int k=0;k<ni;k++) if (!strcasecmp(it[k].key,key)){ j=k; break; }
    if (j<0){ memcpy(b+o,l,ll); o+=ll; continue; }
    if (!it[j].val[0] || used[j]){ changed=1; continue; }  // "no line for this key", or a second line for it
    used[j]=1;
    char val[64]; cfg_line_val(l,ll,val,sizeof val);
    if (!strcmp(val,it[j].val)){ memcpy(b+o,l,ll); o+=ll; continue; }   // already says it
    const char *eq=memchr(l,'=',ll), *note=eq; size_t nn=0;
    while (note<l+ll && *note!='#' && *note!=';') note++;
    if (note<l+ll){ nn=(size_t)(l+ll-note); while (nn && (note[nn-1]=='\n' || note[nn-1]=='\r' || note[nn-1]==' ')) nn--; }
    if (nn>1){ memcpy(b+o,note,nn); o+=nn; o += (size_t)snprintf(b+o,cap-o,"%s",eol); }   // more than the '#' alone
    o += (size_t)snprintf(b+o,cap-o,"%s = %s%s",it[j].key,it[j].val,eol); changed=1;
  }
  for (int k=0;k<ni;k++) if (!used[k] && it[k].val[0]){
    if (o && b[o-1]!='\n') o += (size_t)snprintf(b+o,cap-o,"%s",eol);
    o += (size_t)snprintf(b+o,cap-o,"%s = %s%s",it[k].key,it[k].val,eol); changed=1;
  }
  if (!changed){ free(b); return 0; }
  if (o && b[o-1]!='\n') o += (size_t)snprintf(b+o,cap-o,"%s",eol);
  o += (size_t)snprintf(b+o,cap-o,"%s%s",marker,eol);
  *out=b; *outn=o; return 1;
}
static int  g_cfg_child = 0;                 // the child that is writing a set now
static int  g_cfg_again = 0;                 // another set came meanwhile: ask the clock once more
// A complete set has arrived: bring config.txt on the clock's drive into line with it.
static void cfg_sync_apply(void){
  if (!opt_cfgsync || g_cfgset.n<=0 || !g_drive[0]) return;
  if (g_cfg_child){ g_cfg_again=1; return; }
  pid_t k=fork();
  if (k>0) g_cfg_child=k;
  if (k) return;                                              // the timing loop does not wait
  child_init(-1); drive_lock();
  char full[1400], *old, *neu; size_t got, nn; struct stat st;
  if (drive_resolve("config.txt",full,sizeof full)!=0 || !(old=drive_read(full,&got,&st))){ fprintf(stderr,"[pccd] config sync: cannot read config.txt on %s\n",g_drive); _exit(0); }
  char mark[160], when[32]; time_t now=time(NULL); struct tm tmv; localtime_r(&now,&tmv);
  strftime(when,sizeof when,"%Y-%m-%d %H:%M",&tmv);
  snprintf(mark,sizeof mark,CFG_MARK " %s: %d setting%s from the clock's menu (pccd)",when,g_cfgset.n,g_cfgset.n==1?"":"s");
  if (!cfg_upsert(old,got,g_cfgset.it,g_cfgset.n,mark,&neu,&nn)) _exit(0);        // the file already says all of it
  int kept, e=cfg_store(full,old,got,neu,nn,&kept);
  if (e) fprintf(stderr,"[pccd] config sync: could not write %d setting%s to %s: %s\n",g_cfgset.n,g_cfgset.n==1?"":"s",full,strerror(e));
  else   fprintf(stderr,"[pccd] config sync: wrote %d menu setting%s into %s\n",g_cfgset.n,g_cfgset.n==1?"":"s",full);
  _exit(0);
}
// One $PMCFG line from the clock. A set is used only if it arrives whole and in order.
// A line from the clock is whole when it ends in '*' and the two hex digits of its checksum (NMEA: the XOR of
// what stands between '$' and '*'), with nothing after them. The lines that pccd acts on get this check.
static int nmea_sum_ok(const char *line){
  const char *st=strrchr(line,'*');
  if (line[0]!='$' || !st || !isxdigit((unsigned char)st[1]) || !isxdigit((unsigned char)st[2]) || st[3]) return 0;
  unsigned cs=0; for (const char *p=line+1;p<st;p++) cs^=(unsigned char)*p;
  return cs==(unsigned)strtoul(st+1,NULL,16);
}
static void cfg_sync_line(const char *line){
  if (!nmea_sum_ok(line)) return;
  const char *st=strrchr(line,'*');
  char b[160]; size_t bl=(size_t)(st-line);
  if (bl<8 || bl>=sizeof b) return;
  memcpy(b,line,bl); b[bl]=0;
  char *f[4]; int nf=0; char *s=b+7; f[nf++]=s;                // gen, n, key, value
  for (; *s && nf<4; s++) if (*s==','){ *s=0; f[nf++]=s+1; }
  if (nf!=4) return;
  long gen=atol(f[0]); int idx=atoi(f[1]);
  if (idx==0){
    if (g_cfgset.open && gen==g_cfgset.gen && !strcmp(f[2],"END") && atoi(f[3])==g_cfgset.n) cfg_sync_apply();
    g_cfgset.open=0; g_cfgset.n=0; return;
  }
  if (idx==1){ g_cfgset.open=1; g_cfgset.gen=gen; g_cfgset.n=0; }
  if (!g_cfgset.open || gen!=g_cfgset.gen || idx!=g_cfgset.n+1 || g_cfgset.n>=CFGS_MAX ||
      !f[2][0] || strlen(f[2])>=sizeof g_cfgset.it[0].key || strlen(f[3])>=sizeof g_cfgset.it[0].val){ g_cfgset.open=0; g_cfgset.n=0; return; }
  // These go into a file on the user's drive: a key is letters, digits and '_'; a value adds '.', '+', '-'.
  for (const char *p=f[2]; *p; p++) if (!isalnum((unsigned char)*p) && *p!='_'){ g_cfgset.open=0; g_cfgset.n=0; return; }
  for (const char *p=f[3]; *p; p++) if (!isalnum((unsigned char)*p) && !strchr("_.+-",*p)){ g_cfgset.open=0; g_cfgset.n=0; return; }
  snprintf(g_cfgset.it[g_cfgset.n].key,sizeof g_cfgset.it[0].key,"%s",f[2]);
  snprintf(g_cfgset.it[g_cfgset.n].val,sizeof g_cfgset.it[0].val,"%s",f[3]);
  g_cfgset.n++;
}
// Ask the clock for its menu choices: when the port opens, and when its drive appears. A port that refuses the
// question gets it again when it takes commands again. Until then each turn has one look at the port and no
// write, so the count of commands that were not sent stays true.
static int g_cfg_held = 0;                   // the port refused the question
static void cfg_ask(int sfd){
  if (sfd<0 || !opt_cfgsync) return;
  if (g_cfg_held){ struct pollfd p={sfd,POLLOUT,0}; if (poll(&p,1,0)<=0 || !(p.revents&POLLOUT)) return; }
  if (clock_send(sfd,"menu_export = on")>=0){ g_cfg_ask=0; g_cfg_held=0; return; }
  if (!g_cfg_held) fprintf(stderr,"[pccd] config sync: the question for the clock's menu choices was not sent. It goes out when the port takes commands again\n");
  g_cfg_held=1;
}

// buf holds one HTTP request INCLUDING a POST /drive body (config.txt is a few KB; 64 KB is the cap).
typedef struct { int fd; int ws; char buf[65536]; int len; double t0; long unsent; int more; } Client;   // unsent: commands of this tab that were not written to the clock, in a row. more: frames wait in buf for the next turn
static Client g_cli[MAXCLI];
static int g_kids = 0;                                           // child processes writing answers now
static pid_t g_drv[MAXDRV];                                      // those of them at the clock's drive
static void cors_allow(const Client *c, char *out, size_t cap);   // defined with the HTTP helpers; self-tested
static int req_header(const char *buf, const char *name, char *out, size_t cap);
static int host_ok(const char *h);
static int hist_export(Client *c, const char *series, const char *format, double from, double to);   // ditto
static int g_listen = -1, g_listen6 = -1;                        // at 127.0.0.1, and at [::1]
typedef struct { unsigned long seq, epoch, subms, systick, load; long flags; long calerr; double temp; uint32_t dwt_pps,dwt_sof; unsigned sof_frame; int ext; } Pmtxts;
static int parse_pmtxts(const char *line, Pmtxts *o);          // with the pulse message, below; self-tested

static void b64(const unsigned char *in, int n, char *out){
  static const char T[]="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  int i,o=0;
  for (i=0;i+2<n;i+=3){ out[o++]=T[in[i]>>2]; out[o++]=T[((in[i]&3)<<4)|(in[i+1]>>4)]; out[o++]=T[((in[i+1]&15)<<2)|(in[i+2]>>6)]; out[o++]=T[in[i+2]&63]; }
  if (i<n){ out[o++]=T[in[i]>>2];
    if (i+1<n){ out[o++]=T[((in[i]&3)<<4)|(in[i+1]>>4)]; out[o++]=T[(in[i+1]&15)<<2]; }
    else { out[o++]=T[(in[i]&3)<<4]; out[o++]='='; }
    out[o++]='='; }
  out[o]=0;
}
static int self_test(void){
  static const struct { const char *msg; const char *hex; } V[] = {
    { "abc",            "a9993e364706816aba3e25717850c26c9cd0d89d" },   // RFC 3174
    { "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
                        "84983e441c3bd26ebaae4aa1f95129e5e54670f1" },   // RFC 3174
    { "",               "da39a3ee5e6b4b0d3255bfef95601890afd80709" },
  };
  int fail=0;
  for (size_t i=0;i<sizeof V/sizeof V[0];i++){
    unsigned char d[20]; char hex[41];
    sha1((const unsigned char*)V[i].msg,strlen(V[i].msg),d);
    for (int j=0;j<20;j++) snprintf(hex+2*j,3,"%02x",d[j]);
    if (strcmp(hex,V[i].hex)){ fprintf(stderr,"SHA1 FAIL '%s': %s != %s\n",V[i].msg,hex,V[i].hex); fail=1; }
  }
  // RFC 6455 §1.3 handshake vector
  const char *cat="dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
  unsigned char d[20]; char acc[64];
  sha1((const unsigned char*)cat,strlen(cat),d); b64(d,20,acc);
  if (strcmp(acc,"s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")){ fprintf(stderr,"WS-accept FAIL: %s\n",acc); fail=1; }
  // Prefilter vectors: 50 one-second samples around +100 us with +/-2 us deterministic noise and
  // two 5 ms outliers injected after warm-up. Expect: both outliers gated, 48 accepted samples ->
  // 6 groups of 8, every trimmed mean within 3 us of truth, centre times mid-group.
  pf_sink = pf_test_sink; pf_reset(); pf_rejects=0; pf_groups=0;
  pt_n=0;
  for (int i=0;i<50;i++){
    double off = 100e-6 + (double)(i%5 - 2)*1e-6;
    if (i==25) off = +5e-3;
    if (i==35) off = -5e-3;
    pf_push((double)i, off);
  }
  if (pf_rejects!=2){ fprintf(stderr,"prefilter FAIL: %ld outliers rejected (want 2)\n",pf_rejects); fail=1; }
  if (pt_n!=6){ fprintf(stderr,"prefilter FAIL: %d groups emitted (want 6)\n",pt_n); fail=1; }
  for (int i=0;i<pt_n;i++)
    if (fabs(pt_off[i]-100e-6) > 3e-6){ fprintf(stderr,"prefilter FAIL: group %d mean %+.6fs (want ~+0.000100s)\n",i,pt_off[i]); fail=1; }
  pf_sink = NULL; pf_reset(); pf_rejects=0; pf_groups=0;
  // The computer's clock is stepped, as chrony does when it is far out: 20 pulses 0.3 s out, then right.
  // A group of 8 is from one side of the step.
  pf_sink = pf_test_sink; pt_n=0;
  for (int i=0;i<64;i++) pf_push((double)i, (i<20 ? 0.3 : -0.002) + (double)(i%5-2)*1e-6);
  for (int i=0;i<pt_n;i++)
    if (fabs(pt_off[i]-0.3) > 1e-4 && fabs(pt_off[i]+0.002) > 1e-4){ fprintf(stderr,"prefilter FAIL: group %d has pulses from before and after a step of the clock: %+.6fs\n",i,pt_off[i]); fail=1; }
  if (pt_n<3){ fprintf(stderr,"prefilter FAIL: %d groups around a step of the clock (want 2 before it, and some after)\n",pt_n); fail=1; }
  pf_sink = NULL; pf_reset(); pf_rejects=0; pf_groups=0;
  // The regression that places a pulse where there is no frame clock (Linux). A pulse each second, at frame
  // 1000*k; its message is read 2 ms later. What comes back is the pulse, with those 2 ms.
  for (int c=0;c<3;c++){
    double worst=0, base=5e12, jit = c ? 0.2e6 : 0; int from = c==2 ? 300 : 320, nan_after=0;
    reg_reset();
    if (c==0){ reg_have_prev=1; reg_prev_raw=0; reg_prev_epoch=1e9-1; reg_mono_frame=8.64e9-1000; base=8.64e15; }   // 100 days after the port was opened
    for (int k=0;k<420;k++){
      double sec = k + (c==2 && k>=300 ? 7200 : 0);              // c 2: two hours without a pulse, the port open
      double pulse = base + sec*1e9, arr = pulse + 2e6 + (double)(k%5-2)*jit;
      if (c==1 && k>=320 && k<330) arr = base + 330e9 + 2e6;      // c 1: pccd is held for 10 s, and reads ten messages at once
      double got = reg_pps_mono((unsigned)((long long)(sec*1000) & 0x7FF), 0, 0, 1e9+sec, arr, 80e6);
      if (k>=from && isnan(got)) nan_after++;
      if (k>=from && !isnan(got) && fabs(got-pulse-2e6) > worst) worst = fabs(got-pulse-2e6);
    }
    static const char *what[] = { "100 days after the port was opened", "after pccd was held for 10 s", "after two hours without a pulse" };
    static const double most[] = { 100, 0.5e6, 0.5e6 };       // ns; with the jitter of c 1 and 2 the line itself moves by some 0.1 ms
    if (worst > most[c]){ fprintf(stderr,"regression FAIL: %s a pulse is placed %.0f ns out (at most %.0f)\n",what[c],worst,most[c]); fail=1; }
    if (c==2 && nan_after!=REG_MIN-1){ fprintf(stderr,"regression FAIL: %s the line is learned again from %d pulses (want %d)\n",what[c],nan_after+1,REG_MIN); fail=1; }
  }
  // 40 pulses whose messages come a little sooner in the second half, so the line leans by a hair. Then 50 minutes
  // without a pulse. That far ahead the line cannot say where a frame is: the next message is a point as always.
  reg_reset();
  { double worst=0;
    for (int k=0;k<60;k++){
      double sec = k + (k>=40 ? 3000 : 0), pulse = 5e12 + sec*1e9, arr = pulse + 2e6 + (k<20 ? 0.4e6 : k<40 ? -0.4e6 : 0);
      double got = reg_pps_mono((unsigned)((long long)(sec*1000) & 0x7FF), 0, 0, 1e9+sec, arr, 80e6);
      if (k>=40 && !isnan(got) && fabs(got-pulse-2e6) > worst) worst = fabs(got-pulse-2e6);
    }
    if (worst > 0.5e6){ fprintf(stderr,"regression FAIL: after 50 minutes without a pulse one is placed %.0f ns out (at most 500000)\n",worst); fail=1; }
  }
  reg_reset();
  // Flight-recorder readout over a temp day of ten minutes (T + S rows every 60 s): series=sats sends
  // the first S row of each 120 s bucket with its satellite list intact; series=sky still aggregates.
  char hdir[] = "/tmp/pccd-selftest-XXXXXX";
  if (mkdtemp(hdir)){
    const char *keep = opt_hist; opt_hist = hdir;
    char hp[4400]; snprintf(hp,sizeof hp,"%s/1970-01-02.log",hdir);   // the UTC day holding t=90000
    FILE *hf = fopen(hp,"w");
    if (hf){
      for (int k=0;k<10;k++){
        fprintf(hf,"T,%d,1.0,0.5,0.000,30.0\n",90000+k*60);
        fprintf(hf,"S,%d,1,8,0.90,GP%d:%d:45:40;GA5:300:10:-1\n",90000+k*60,k+1,10*k);
      }
      fclose(hf);
      size_t n=0; char *b=hist_query("series=sats&from=90000&to=90600&points=5",&n);
      int rows=0; for (size_t i=0; b && i<n; i++) if (b[i]=='\n') rows++;
      if (!b || strncmp(b,"t,sats\n",7) || rows!=6 || !strstr(b,"\n90000,GP1:0:45:40;GA5:300:10:-1\n")
          || !strstr(b,"\n90480,GP9:80:45:40;GA5:300:10:-1\n")){
        fprintf(stderr,"history sats FAIL: %.*s\n",(int)n,b?b:""); fail=1;
      }
      free(b);
      b=hist_query("series=sky&from=90000&to=90600&points=5",&n);
      if (!b || strncmp(b,"t,fix,used,hdop,nsats,cn0_mean,cn0_max\n",39)){ fprintf(stderr,"history sky FAIL\n"); fail=1; }
      free(b);
      // P rows: the recorder's GGA/GSA parse writes a position sample; series=pos passes it through.
      hist_feed_nmea("$GNGGA,120000.00,5212.31800,N,00007.30800,E,1,09,0.98,21.0,M,45.3,M,,*7A",90300.0);
      hist_feed_nmea("$GNGSA,A,3,02,05,12,,,,,,,,,,2.10,0.98,1.85*00",90300.0);
      if (fabs(hs_fix.lat-52.2053)>1e-5 || fabs(hs_fix.lon-0.1218)>1e-5 || hs_fix.type!=3 || fabs(hs_fix.pdop-2.10)>1e-6 || fabs(hs_fix.vdop-1.85)>1e-6 || fabs(hs_fix.alt-21.0)>1e-6){
        fprintf(stderr,"history P parse FAIL: lat=%.6f lon=%.6f type=%d pdop=%.2f vdop=%.2f alt=%.1f\n",hs_fix.lat,hs_fix.lon,hs_fix.type,hs_fix.pdop,hs_fix.vdop,hs_fix.alt); fail=1; }
      hist_P(90300.0); hist_P(90310.0);
      if (g_histf){ fclose(g_histf); g_histf=NULL; g_hist_day[0]=0; }   // the self-test's temp day, not a real one
      b=hist_query("series=pos&from=90000&to=90600&points=600",&n);
      if (!b || strncmp(b,"t,lat,lon,alt,hdop,pdop,vdop,fix,used\n",38) || !strstr(b,"\n90300,52.205300,0.121800,21.0,0.98,2.10,1.85,3,9\n") || !strstr(b,"\n90310,52.205300,")){
        fprintf(stderr,"history pos FAIL: %.*s\n",(int)n,b?b:""); fail=1; }
      free(b);
      hs_fix.seen=0; hs_fix.fix=0;
      // C rows: the DWT delta needs consecutive seconds; a +1 ms attribution slip folds back; a gap
      // leaves the DWT field empty.
      hist_C(90301, 999, 70, 79999, 1, 1000000000u);                  // first: residual only
      hist_C(90302,   1, 79990, 79999, 1, 1080000123u);               // +123 ticks; 1.0001 ms folds to 112.5 ns
      hist_C(90304,   0, 79990, 79999, 1, 1240000000u);               // gap: no DWT delta
      if (g_histf){ fclose(g_histf); g_histf=NULL; g_hist_day[0]=0; }
      b=hist_query("series=phase&from=90000&to=90600&points=600",&n);
      if (!b || !strstr(b,"t,dwt_ticks,residual_ns\n90301,,-887.5\n90302,123,112.5\n90304,,112.5\n")){
        fprintf(stderr,"history phase FAIL: %.*s\n",(int)n,b?b:""); fail=1; }
      free(b);
      // Exports, through a socketpair standing in for the client.
      { static Client tc; int sv[2];
        static const struct { const char *series, *format, *want; } X[] = {
          { "phase",  "stable32", "\r\n\r\n40588.045162 1.537500e-06\n" },
          { "timing", "chrony",   "\n1970-01-02 01:00:00.000 PCC     0 N 1  1.000000e-06  1.000000e-06  5.000e-07\n" },
          { "phase",  "csv",      "\r\n\r\nt,dwt_ticks,residual_ns\n90301,,-887.5\n90302,123,112.5\n" },
        };
        for (unsigned i=0;i<sizeof X/sizeof *X;i++){
          if (socketpair(AF_UNIX,SOCK_STREAM,0,sv)!=0){ fail=1; break; }
          tc.fd=sv[0]; tc.buf[0]=0;
          int rc=hist_export(&tc,X[i].series,X[i].format,90000,90600);
          char got[4096]; size_t gl=0; ssize_t r;
          while (gl<sizeof got-1 && (r=read(sv[1],got+gl,sizeof got-1-gl))>0) gl+=(size_t)r;
          got[gl]=0; close(sv[1]);
          if (rc!=0 || !strstr(got,X[i].want)){ fprintf(stderr,"export %s/%s FAIL:\n%s\n",X[i].series,X[i].format,got); fail=1; }
        }
        if (hist_export(&tc,"pos","stable32",90000,90600)!=-1){ fprintf(stderr,"export accepted pos/stable32\n"); fail=1; }
      }
      // Full stream: lines and commands land in hourly files with their stamps; closed hours gzip;
      // series=stream reads them back as kept, format=nmea strips the stamps and the commands.
      { int keepF=opt_raw_days; opt_raw_days=30000;
        raw_line_at(90000000.0,"$GNRMC,010000.00,A*00",0);
        raw_line_at(90000500.0,"pps = on",1);
        raw_line_at(90001000.0,"$PMTXTS,1,90001*00\r",0);
        raw_line_at(93600000.0,"$GNRMC,020000.00,A*00",0);          // the next UTC hour
        if (g_rawf){ fclose(g_rawf); g_rawf=NULL; } g_raw_hour[0]=0;
        clean_run(time(NULL),0,1);
        { char p[4500]; struct stat z; snprintf(p,sizeof p,"%s/stream/1970-01-02T02.nmea.gz",hdir);
          if (gzip_path() && stat(p,&z)!=0){ fprintf(stderr,"stream gzip FAIL\n"); fail=1; } }
        static const struct { double from, to; int strip; const char *want; } R[] = {
          { 90000, 90000.6, 0, "90000000 $GNRMC,010000.00,A*00\n90000500 > pps = on\n" },    // the window cuts at 600 ms
          { 90000, 93601, 1, "$GNRMC,010000.00,A*00\n$PMTXTS,1,90001*00\n$GNRMC,020000.00,A*00\n" },
        };
        for (unsigned i=0;i<sizeof R/sizeof *R;i++){
          int sv[2]; if (socketpair(AF_UNIX,SOCK_STREAM,0,sv)!=0){ fail=1; break; }
          raw_export(sv[0],R[i].from,R[i].to,R[i].strip); close(sv[0]);
          char got[2048]; size_t gl=0; ssize_t r;
          while (gl<sizeof got-1 && (r=read(sv[1],got+gl,sizeof got-1-gl))>0) gl+=(size_t)r;
          got[gl]=0; close(sv[1]);
          if (strcmp(got,R[i].want)){ fprintf(stderr,"stream read %u FAIL:\n%s\n",i,got); fail=1; }
        }
        char hs[320]; int kr=opt_retain; opt_retain=30000; hist_summary(hs,sizeof hs); opt_retain=kr;
        if (!strstr(hs,"\"stream\":{\"from\":\"1970-01-02T01\",\"hours\":2,")){ fprintf(stderr,"stream summary FAIL: %s\n",hs); fail=1; }
        char rd[4400]; snprintf(rd,sizeof rd,"%s/stream",hdir);
        DIR *d=opendir(rd); struct dirent *e;
        if (d){ while ((e=readdir(d))) if (raw_name(e->d_name)){ char p[4700]; snprintf(p,sizeof p,"%s/%s",rd,e->d_name); unlink(p); } closedir(d); }
        rmdir(rd);
        opt_raw_days=keepF; }
      // The size of a folder: what is over goes, the oldest name first, and never the file that is open.
      { char bd[4400], p[4700]; snprintf(bd,sizeof bd,"%s/bound",hdir); mkdir(bd,0700);
        #define PUT6 for (int i=0;i<6;i++){ snprintf(p,sizeof p,"%s/2026-01-01T%02d.nmea%s",bd,i,i&1?".gz":""); FILE *f=fopen(p,"w"); if (f){ fprintf(f,"%0999d\n",i); fclose(f); } }
        #define LEFT(mask,what) { int m=0; struct stat z; for (int i=0;i<6;i++){ snprintf(p,sizeof p,"%s/2026-01-01T%02d.nmea%s",bd,i,i&1?".gz":""); if (stat(p,&z)==0) m|=1<<i; } \
          if (m!=(mask)){ fprintf(stderr,"bound FAIL (%s): left 0x%x, want 0x%x\n",what,m,mask); fail=1; } }
        snprintf(p,sizeof p,"%s/notes.txt",bd); { FILE *f=fopen(p,"w"); if (f){ fprintf(f,"%09999d\n",1); fclose(f); } }   // not the recorder's: neither counted nor removed
        PUT6; if (clean_bound(bd,raw_name,"2026-01-01T05",13,6000,99)!=0) { fprintf(stderr,"bound FAIL: removed within the size\n"); fail=1; } LEFT(0x3f,"within the size");
        PUT6; clean_bound(bd,raw_name,"2026-01-01T05",13,3500,99); LEFT(0x38,"over the size");
        PUT6; clean_bound(bd,raw_name,"2026-01-01T05",13,1LL<<40,2); LEFT(0x30,"over the number");
        PUT6; clean_bound(bd,raw_name,"2026-01-01T00",13,1500,99); LEFT(0x01,"the open file is the oldest");
        PUT6; clean_bound(bd,raw_name,NULL,0,0,99); LEFT(0x00,"no room at all");
        struct stat z; snprintf(p,sizeof p,"%s/notes.txt",bd); if (stat(p,&z)!=0){ fprintf(stderr,"bound FAIL: a file of another kind went\n"); fail=1; }
        unlink(p); rmdir(bd);
        #undef PUT6
        #undef LEFT
        static const struct { const char *n; int own; } B[] = { {"config-20261224-101500.txt",1}, {"config-20261224-101500-2.txt",1}, {"config-20261224-101500-99.txt",1},
          {"config-20261224-1015.txt",0}, {"config-as-it-came.txt",0}, {"config-20261224-101500-.txt",0}, {"config-20261224-101500-2.txt.gz",0}, {"config-2026122x-101500.txt",0} };
        for (unsigned i=0;i<sizeof B/sizeof *B;i++) if (cfg_backup_own(B[i].n)!=B[i].own){ fprintf(stderr,"bound FAIL: %s\n",B[i].n); fail=1; } }
      // gzip: an old day compresses, reads back the same through `gzip -dc`, and counts once.
      if (gzip_path()){
        size_t n0=0; char *b0=hist_query("series=pos&from=90000&to=90600&points=600",&n0);
        struct stat gst; char gp[4500]; snprintf(gp,sizeof gp,"%s.gz",hp);
        clean_run(time(NULL),0,1); if (stat(hp,&gst)!=0){ fprintf(stderr,"clean-up FAIL: a day went without a confirmed date\n"); fail=1; }
        { int kr=opt_retain; opt_retain=30000; clean_run(time(NULL),1,1); opt_retain=kr; }
        if (stat(hp,&gst)==0 || stat(gp,&gst)!=0){ fprintf(stderr,"gzip FAIL: .log/.log.gz state\n"); fail=1; }
        size_t n1=0; char *b1=hist_query("series=pos&from=90000&to=90600&points=600",&n1);
        if (!b0 || !b1 || n0!=n1 || memcmp(b0,b1,n0)){ fprintf(stderr,"gzip read-back FAIL\n"); fail=1; }
        free(b0); free(b1);
        char hs[256]; int kr=opt_retain; opt_retain=30000; hist_summary(hs,sizeof hs); opt_retain=kr;
        if (!strstr(hs,"\"days\":1,")){ fprintf(stderr,"gzip summary FAIL: %s\n",hs); fail=1; }
        clean_run(time(NULL),1,1); if (stat(gp,&gst)==0){ fprintf(stderr,"clean-up FAIL: a day past its retention stayed\n"); fail=1; unlink(gp); }
      }
      unlink(hp);
    }
    rmdir(hdir);
    opt_hist = keep;
  }
  // Satellites. A last message with two of them ends in a signal number, which is not a satellite. A place is
  // free again 90 s after its satellite was last seen. "Used" is what the GSA lines list, up to 12 in each;
  // GGA stops at 12, and counts only when there is no GSA.
  { hs_n=0; memset(&hs_fix,0,sizeof hs_fix);
    hist_feed_nmea("$GPGSV,1,1,02,05,30,180,40,12,60,270,,1*00",1000);
    if (hs_n!=2 || hs_sat[0].prn!=5 || hs_sat[0].cn0!=40 || hs_sat[1].prn!=12 || hs_sat[1].cn0!=-1){ fprintf(stderr,"GSV FAIL: %d satellites, want 2\n",hs_n); fail=1; }
    char b[80]; hs_n=0;
    for (int i=1;i<=HS_MAX;i++){ snprintf(b,sizeof b,"$GPGSV,1,1,01,%d,30,180,40,1*00",i); hist_feed_nmea(b,1000+(i>1)*80); }
    hist_feed_nmea("$GAGSV,1,1,01,36,50,100,45,7*00",1080);              // every place taken, none of them old
    int full=hs_n; hist_feed_nmea("$GAGSV,1,1,01,36,50,100,45,7*00",1095);    // the first one was last seen 95 s ago
    if (full!=HS_MAX || hs_n!=HS_MAX || strcmp(hs_sat[0].tk,"GA") || hs_sat[0].prn!=36){ fprintf(stderr,"satellite table FAIL: %d places, first %s%d\n",hs_n,hs_sat[0].tk,hs_sat[0].prn); fail=1; }
    hist_feed_nmea("$GNGGA,120000.00,,,,,1,12,0.98,21.0,M,45.3,M,,*00",2000);
    if (hs_used(2000)!=12){ fprintf(stderr,"used FAIL: %d from GGA, want 12\n",hs_used(2000)); fail=1; }
    for (int turn=0;turn<2;turn++){                                      // twice: a second does not add to the one before
      hist_feed_nmea("$GNGSA,A,3,02,05,12,15,18,24,25,29,,,,,2.10,0.98,1.85,1*00",2000+turn);
      hist_feed_nmea("$GNGSA,A,3,04,11,19,27,36,,,,,,,,2.10,0.98,1.85,3*00",2000+turn);
      hist_feed_nmea("$PMBRIT,1,2,3*00",2000+turn);                      // the firmware's own lines come between the receiver's
      hist_feed_nmea("$GNGSA,A,3,68,69,78,,,,,,,,,,2.10,0.98,1.85,2*00",2000+turn);
      hist_feed_nmea("$GPGSV,1,1,00,1*00",2000+turn); }
    if (hs_used(2001)!=16){ fprintf(stderr,"used FAIL: %d from GSA, want 16\n",hs_used(2001)); fail=1; }
    if (hs_used(2060)!=12){ fprintf(stderr,"used FAIL: %d long after the last GSA, want GGA's 12\n",hs_used(2060)); fail=1; }
    hs_n=0; memset(&hs_fix,0,sizeof hs_fix); }
  { time_t t=time(NULL); date_note((double)t-3000); int a=date_ok(t), b=date_ok(t+86400), c=date_ok(t-86400); date_note((double)t+4000); int d=date_ok(t);
    if (!a || b || c || d){ fprintf(stderr,"date_ok FAIL: %d %d %d %d\n",a,b,c,d); fail=1; } }
  // Data dir: the OS's place for daemon state, per platform and privilege.
  { char o[256]; struct { int mac, root; const char *st, *xdg, *home, *want; } D[] = {
      { 1, 1, NULL, NULL, NULL,        "/Library/Application Support/Precision Clock Companion/pccd/history" },
      { 1, 0, NULL, NULL, "/Users/x",  "/Users/x/Library/Application Support/Precision Clock Companion/pccd/history" },
      { 0, 1, "/var/lib/pcc:/x", NULL, NULL, "/var/lib/pcc/history" },
      { 0, 1, NULL, NULL, NULL,        "/var/lib/pcc/history" },
      { 0, 0, NULL, "/home/x/.st", "/home/x", "/home/x/.st/pcc/history" },
      { 0, 0, NULL, NULL, "/home/x",   "/home/x/.local/state/pcc/history" },
    };
    for (unsigned i=0;i<sizeof D/sizeof *D;i++)
      if (hist_dir_for(D[i].mac,D[i].root,D[i].st,D[i].xdg,D[i].home,o,sizeof o)!=0 || strcmp(o,D[i].want)){ fprintf(stderr,"hist_dir_for FAIL %u: %s\n",i,o); fail=1; } }
  // Migration: day files move (plain and gz), anything else stays, a name already there isn't clobbered.
  { char a[]="/tmp/pccd-mig-a-XXXXXX", z[]="/tmp/pccd-mig-z-XXXXXX";
    if (mkdtemp(a) && mkdtemp(z)){
      const char *names[]={ "2026-01-01.log", "2026-01-02.log.gz", "notes.txt", "2026-01-03.log" };
      for (unsigned i=0;i<4;i++){ char p[512]; snprintf(p,sizeof p,"%s/%s",a,names[i]); FILE *f=fopen(p,"w"); if (f){ fputs("a\n",f); fclose(f); } }
      { char p[512]; snprintf(p,sizeof p,"%s/2026-01-03.log",z); FILE *f=fopen(p,"w"); if (f){ fputs("z\n",f); fclose(f); } }
      int m=hist_migrate(a,z); struct stat st; char p[512], q[64]="";
      snprintf(p,sizeof p,"%s/2026-01-03.log",z); FILE *f=fopen(p,"r"); if (f){ if (!fgets(q,sizeof q,f)) q[0]=0; fclose(f); }
      char p1[512], p2[512], p3[512]; snprintf(p1,sizeof p1,"%s/2026-01-02.log.gz",z); snprintf(p2,sizeof p2,"%s/notes.txt",a); snprintf(p3,sizeof p3,"%s/2026-01-03.log",a);
      if (m!=2 || stat(p1,&st)!=0 || stat(p2,&st)!=0 || stat(p3,&st)!=0 || strcmp(q,"z\n")){ fprintf(stderr,"hist_migrate FAIL (moved %d)\n",m); fail=1; }
      const char *rm[]={ "2026-01-01.log", "2026-01-02.log.gz", "2026-01-03.log" };
      for (unsigned i=0;i<3;i++){ snprintf(p,sizeof p,"%s/%s",z,rm[i]); unlink(p); }
      snprintf(p,sizeof p,"%s/notes.txt",a); unlink(p); snprintf(p,sizeof p,"%s/2026-01-03.log",a); unlink(p);
      rmdir(a); rmdir(z);
    } }
  // Who may read the recordings: root and one group as a service, one user when run by hand.
  if (rec_mode(1,1)!=0750 || rec_mode(1,0)!=0640 || rec_mode(0,1)!=0700 || rec_mode(0,0)!=0600){ fprintf(stderr,"rec_mode FAIL\n"); fail=1; }
  // A pulse has to be placed close to its message: from 2 ms after it to 200 ms before.
  { static const struct { double late; int ok; } P[] = { {0,1},{1,1},{199,1},{201,0},{-1,1},{-3,0},{1024,0},{-1000,0},{2048,0} };
    for (unsigned i=0;i<sizeof P/sizeof *P;i++) if (pulse_on_time(5e12-P[i].late*1e6,5e12)!=P[i].ok){ fprintf(stderr,"pulse_on_time FAIL: %g ms\n",P[i].late); fail=1; } }
  // The clock's drive is known by its USB device, never by its name.
  { static const char *other[] = { "", "devfs", "/dev/", "/dev/null", "/dev/disk0", "/dev/../etc", "/Volumes/CLOCK" };
    for (unsigned i=0;i<sizeof other/sizeof *other;i++) if (volume_is_clock(other[i])){ fprintf(stderr,"volume_is_clock FAIL: accepted '%s'\n",other[i]); fail=1; } }
  { char h[41]; sha1_hex("abc",3,h); if (strcmp(h,"a9993e364706816aba3e25717850c26c9cd0d89d")){ fprintf(stderr,"sha1_hex FAIL: %s\n",h); fail=1; } }
  // Drive-name hygiene: nothing outside the volume root is ever resolved, mounted or not.
  { char out[64]; const char *bad[]={ "../etc/passwd", "a/b", ".hidden", "", "x\\y" };
    for (unsigned i=0;i<sizeof bad/sizeof *bad;i++) if (drive_resolve(bad[i],out,sizeof out)==0){ fprintf(stderr,"drive_resolve FAIL: accepted '%s'\n",bad[i]); fail=1; } }
  // CORS on the private endpoints: the app's origins are echoed, anything else (or an Origin smuggled in
  // a posted body) gets no Allow-Origin, and no Origin at all needs none.
  { static Client t; char h[300];
    static const struct { const char *req; const char *want; } C[] = {
      { "GET /history HTTP/1.1\r\nHost: x\r\nOrigin: https://pcc.ptrl.ws\r\n\r\n", "Access-Control-Allow-Origin: https://pcc.ptrl.ws\r\n" },
      { "GET /drive HTTP/1.1\r\nOrigin: http://localhost:8765\r\n\r\n",          "Access-Control-Allow-Origin: http://localhost:8765\r\n" },
      { "GET /history HTTP/1.1\r\nOrigin: https://evil.example\r\n\r\n",         NULL },
      { "GET /history HTTP/1.1\r\nOrigin: http://localhost.evil.com\r\n\r\n",    NULL },
      { "GET /history HTTP/1.1\r\nHost: x\r\n\r\n",                               NULL },
      { "POST /drive HTTP/1.1\r\nHost: x\r\n\r\nx\nOrigin: https://pcc.ptrl.ws\r\n", NULL },
      { "GET /history?Origin: http://localhost/ HTTP/1.1\r\nHost: x\r\n\r\n", NULL },
      { "GET /history?Origin: http://localhost/ HTTP/1.1\r\nHost: x\r\nOrigin: https://evil.example\r\n\r\n", NULL },
      { "GET /raw HTTP/1.1\r\nX-Origin: https://pcc.ptrl.ws\r\norigin:https://pcc.ptrl.ws \r\n\r\n", "Access-Control-Allow-Origin: https://pcc.ptrl.ws\r\n" },
    };
    for (unsigned i=0;i<sizeof C/sizeof *C;i++){
      snprintf(t.buf,sizeof t.buf,"%s",C[i].req); cors_allow(&t,h,sizeof h);
      int has=strstr(h,"Allow-Origin")!=NULL;
      if (C[i].want ? !strstr(h,C[i].want) : has){ fprintf(stderr,"cors FAIL %u: %s\n",i,h); fail=1; } } }
  // Hosts: this computer's own names, with or without a port, and no Host at all.
  { static const struct { const char *h; int ok; } H[] = { {"",1}, {"localhost",1}, {"LOCALHOST:4192",1}, {"127.0.0.1:4192",1}, {"[::1]",1}, {"[::1]:80",1},
      {"localhost.evil.example",0}, {"evil.example",0}, {"127.0.0.1.evil.example:4192",0}, {"127.0.0.2",0}, {"0.0.0.0:4192",0}, {"localhost:80@evil.example",0}, {"localhost ",0}, {"::1",0} };
    for (unsigned i=0;i<sizeof H/sizeof *H;i++) if (host_ok(H[i].h)!=H[i].ok){ fprintf(stderr,"host FAIL '%s'\n",H[i].h); fail=1; } }
  { char v[40]; const char *r="GET /?Host: a HTTP/1.1\r\nHost:  one \r\nhost: two\r\nX-Host: three\r\nEmpty:\r\nOdd: a\tb\x01\r\n\r\nHost: four\r\n";
    if (req_header(r,"Host",v,sizeof v)!=2 || strcmp(v,"one")){ fprintf(stderr,"req_header FAIL: '%s'\n",v); fail=1; }
    if (req_header(r,"Empty",v,sizeof v)!=1 || v[0]){ fprintf(stderr,"req_header FAIL: empty\n"); fail=1; }
    if (req_header(r,"Odd",v,sizeof v)!=1 || strcmp(v,"a?b?")){ fprintf(stderr,"req_header FAIL: '%s'\n",v); fail=1; }
    if (req_header(r,"None",v,sizeof v)!=0 || req_header("GET /",  "Host",v,sizeof v)!=0){ fprintf(stderr,"req_header FAIL: absent\n"); fail=1; } }
  // config sync: the upsert that puts the clock's menu choices into config.txt, and the set reader.
  { static const CfgItem it[] = { {"page_ms","2250"}, {"freq_hold","on"}, {"MODE_UNIX","disabled"}, {"brightness",""}, {"nmea","rmc"} };
    const char *mk = CFG_MARK " T";
    static const struct { const char *in, *want; } U[] = {
      // rewritten in place, comment kept, a duplicate dropped, "no line" removes, a missing key appended, CRLF kept
      { "# top\r\nPage_MS = 2000\r\nbrightness = 2000\r\nMODE_UNIX=enabled\r\npage_ms = 9\r\nnmea = rmc\r\n",
        "# top\r\npage_ms = 2250\r\nMODE_UNIX = disabled\r\nnmea = rmc\r\nfreq_hold = on\r\n# synced T\r\n" },
      // a commented-out line is not the key's line; LF file; no final newline; the old sync comment is replaced
      { "#page_ms = 1\n# synced 2026-11-12 08:45: 1 setting from the clock's menu (pccd)\n; freq_hold = off\nnmea=rmc",
        "#page_ms = 1\n; freq_hold = off\nnmea=rmc\npage_ms = 2250\nfreq_hold = on\nMODE_UNIX = disabled\n# synced T\n" },
      // already says all of it: no change, and so no write
      { "page_ms=2250\nfreq_hold = on\nMODE_UNIX = disabled\n# synced old\nnmea = rmc\n", NULL },
      // a note after a value goes to a line of its own above the setting (the clock reads all after '=' as the
      // value); the lines of the learned model, which the set does not name, stay byte for byte
      { "page_ms = 2000   # how long a page shows\nfreq_hold = off ; my note\nnmea = rmc # as it was\ntc_a1 = 1.5e-3   # learned\n tc_seed=on\nMODE_UNIX=disabled#\n",
        "# how long a page shows\npage_ms = 2250\n; my note\nfreq_hold = on\n# as it was\nnmea = rmc\ntc_a1 = 1.5e-3   # learned\n tc_seed=on\nMODE_UNIX = disabled\n# synced T\n" },
      // only a sync line of pccd or of the clock is replaced: any other comment that begins "# synced" is the owner's
      { "# synced the day I moved house\n# synced 2026-11-12 08:45: 2 settings from the clock's menu (pccd)\n# synced 2026-11-12 08:45 by the clock   \n#synced\n# synced 2026-11-12 08:45 by the clock, I think\n# synced 2026-11-12 08:45: mine\npage_ms = 1\n",
        "# synced the day I moved house\n#synced\n# synced 2026-11-12 08:45 by the clock, I think\n# synced 2026-11-12 08:45: mine\npage_ms = 2250\nfreq_hold = on\nMODE_UNIX = disabled\nnmea = rmc\n# synced T\n" },
    };
    for (unsigned i=0;i<sizeof U/sizeof *U;i++){
      char *o; size_t on; int ch=cfg_upsert(U[i].in,strlen(U[i].in),it,5,mk,&o,&on);
      if (U[i].want ? (!ch || on!=strlen(U[i].want) || memcmp(o,U[i].want,on)) : ch){
        fprintf(stderr,"cfg_upsert FAIL %u: %.*s\n",i,ch?(int)on:0,ch?o:""); fail=1; }
      else if (ch){ char *o2; size_t on2;                      // and its own result is left as it is
        if (cfg_upsert(o,on,it,5,mk,&o2,&on2)){ fprintf(stderr,"cfg_upsert FAIL %u: changed again: %.*s\n",i,(int)on2,o2); fail=1; free(o2); } }
      free(o); }
    // the set reader: whole and in order is taken; a bad checksum, a gap or a strange value is not
    int save=opt_cfgsync; opt_cfgsync=0;                       // parse only: never touch a drive from the self-test
    static const struct { const char *l[4]; int n; } S[] = {
      { { "$PMCFG,7,1,page_ms,2250*4C", "$PMCFG,7,2,freq_hold,on*33", NULL }, 2 },
      { { "$PMCFG,7,1,page_ms,2250*4D", NULL }, 0 },           // checksum
      { { "$PMCFG,7,2,freq_hold,on*33", NULL }, 0 },           // starts at 2
      { { "$PMCFG,7,1,text,a/b*00", NULL }, 0 },               // a value with a '/' (and a wrong checksum)
    };
    for (unsigned i=0;i<sizeof S/sizeof *S;i++){
      g_cfgset.open=0; g_cfgset.n=0;
      for (int k=0;k<4 && S[i].l[k];k++){
        char b[96]; snprintf(b,sizeof b,"%s",S[i].l[k]);
        const char *st=strrchr(b,'*'); unsigned cs=0; for (const char *q=b+1;q<st;q++) cs^=(unsigned char)*q;
        if (i==0 || i==2) snprintf((char*)st,8,"*%02X",cs);   // the good sets carry a computed checksum
        cfg_sync_line(b); }
      if (g_cfgset.n!=S[i].n){ fprintf(stderr,"cfg set FAIL %u: %d lines taken\n",i,g_cfgset.n); fail=1; } }
    g_cfgset.open=0; g_cfgset.n=0; opt_cfgsync=save; }
  // The rate of the clock's counter: one reading far from the learned rate changes nothing, a rate that stays does.
  { Rate r={80e6,0,0,0}; int bad=0, said=0;
    #define STEADY(n) for (int i=0;i<(n);i++) said+=rate_note(&r,80000010.0+(double)(i%7-3))
    rate_note(&r,64000000.0); if (r.have) bad|=1;                       // the first reading alone is no rate
    rate_note(&r,80000010.0); if (r.have) bad|=1;                       // nor are two that do not agree
    rate_note(&r,80000012.0); if (!r.have || fabs(r.f-80000011.0)>2) bad|=1;
    STEADY(30); if (fabs(r.f-80000010.0)>4 || said) bad|=2;
    double f=r.f;
    rate_note(&r,64000000.0); rate_note(&r,96000000.0); if (r.f!=f) bad|=4;      // a pulse that came early, and the long second after it
    rate_note(&r,75100000.0); if (r.f!=f) bad|=4;                       // 162 s without a message: the 32-bit count went round three times
    rate_note(&r,120000000.0); rate_note(&r,-80000010.0); if (r.f!=f || !r.have) bad|=4;
    rate_note(&r,80009000.0); if (r.f!=f) bad|=4;                       // 112 ppm away in one second: no oscillator does that
    STEADY(5); if (fabs(r.f-80000010.0)>4) bad|=8;
    for (int i=0;i<7;i++) said+=rate_note(&r,72000000.0+(double)(i%3));
    if (fabs(r.f-80000010.0)>4 || said) bad|=16;                        // seven seconds at another rate: not yet
    said+=rate_note(&r,72000001.0); if (fabs(r.f-72000001.0)>2 || said!=1) bad|=16;   // the eighth: the oscillator has changed
    for (int i=0;i<4;i++) rate_note(&r,80000010.0);
    rate_note(&r,72000001.0); for (int i=0;i<4;i++) rate_note(&r,80000010.0);
    if (fabs(r.f-72000001.0)>2) bad|=32;                                // the other rate has to hold without a break
    r=(Rate){80e6,0,0,0}; said=0;
    for (int i=0;i<600;i++) said+=rate_note(&r,80000000.0+40.0*i);      // a drift of 0.5 ppm each second is followed
    if (!r.have || fabs(r.f-(80000000.0+40.0*599))>500 || said) bad|=64;
    #undef STEADY
    if (bad){ fprintf(stderr,"counter rate FAIL (0x%x)\n",bad); fail=1; } }
  // The pulse message counts when its checksum is right, and has two digits and nothing after them.
  { static const struct { const char *l; int ok; } M[] = {
      { "$PMTXTS,7,1798000000,0,79990,79999,-40,12,32,7*2F", 1 },
      { "$PMTXTS,7,1798000000,0,79990,79999,-40,12,32,7,1000000000,512,999990000*0D", 1 },
      { "$PMTXTS,7,1798000000,0,79990,79999,-40,12,32,7*2f", 1 },      // small letters are the same number
      { "$PMTXTS,7,1798000001,0,79990,79999,-40,12,32,7*2F", 0 },      // a digit changed on the way
      { "$PMTXTS,7,1798000000,0,79990,79999,-40,12,32,7*2", 0 },
      { "$PMTXTS,7,1798000000,0,79990,79999,-40,12,32,7*2F0", 0 },
      { "$PMTXTS,7,1798000000,0,79990,79999,-40,12,32,7", 0 },
      { "$PMTXTS,7,1798000000,0,79990,79999,-40,12,32,7*", 0 },
    };
    for (unsigned i=0;i<sizeof M/sizeof *M;i++){ Pmtxts x;
      if ((parse_pmtxts(M[i].l,&x)==0)!=M[i].ok){ fprintf(stderr,"pulse message FAIL %u: %s\n",i,M[i].l); fail=1; }
      else if (M[i].ok && (x.epoch!=1798000000UL || x.flags!=7 || x.ext!=(i==1))){ fprintf(stderr,"pulse message FAIL %u: read wrong\n",i); fail=1; } } }
  fprintf(stderr,"[pccd] self-test %s\n",fail?"FAILED":"OK");
  return fail;
}
static void cli_close(Client *c){ if (c->fd>=0) close(c->fd); c->fd=-1; }
// One unmasked frame (RFC 6455 5.1: a server never masks), header and text in one call. A frame that does
// not go out whole would leave the client out of step, so that client is dropped. A browser tab that was
// put to sleep ends here; it connects again when it wakes.
static void ws_send(Client *c, int op, const void *msg, int n){
  if (!c->ws || c->fd<0) return;
  unsigned char f[4+1024]; int h=2;
  if (n > 1024) n = 1024;                                        // the longest line we send is under 600
  f[0]=(unsigned char)(0x80|op);
  if (n < 126) f[1]=(unsigned char)n;
  else { f[1]=126; f[2]=(unsigned char)(n>>8); f[3]=(unsigned char)n; h=4; }
  memcpy(f+h,msg,(size_t)n);
  ssize_t w=send(c->fd,f,(size_t)(h+n),MSG_DONTWAIT);
  if (w==h+n) return;
  if (w>=0 || errno==EAGAIN || errno==EWOULDBLOCK || errno==ENOBUFS){
    fprintf(stderr,"[pccd] a client stopped reading — dropped it\n");
    struct linger now={1,0}; setsockopt(c->fd,SOL_SOCKET,SO_LINGER,&now,sizeof now);   // free what it never read
  }
  cli_close(c);
}
static void ws_send_text(Client *c, const char *msg, int n){ ws_send(c,0x1,msg,n); }
static void broadcast_line(const char *line){
  char msg[600]; int n=snprintf(msg,sizeof msg,"%s",line); if (n<=0) return;
  for (char *p=msg; *p; p++) if (*p&0x80) *p='?';      // damaged on its way: a browser ends a connection that brings it a byte that is not text
  for (int i=0;i<MAXCLI;i++) if (g_cli[i].fd>=0 && g_cli[i].ws) ws_send_text(&g_cli[i],msg,n);
}
// This computer has two addresses for itself, and "localhost" is both: 127.0.0.1 and [::1]. A browser may ask at
// [::1] first. If pccd did not listen there, any program of any account could, and answer http://localhost:<port>
// in pccd's place: with a page that the browser then takes for the app's, and that pccd would trust by its origin.
// So pccd listens at both (six: at [::1]), and every rule on Host and Origin is the same for both.
static int listen_open(int port, int six){
  int fd = socket(six?AF_INET6:AF_INET, SOCK_STREAM, 0);
  if (fd<0) return -1;                                  // a computer without IPv6 has no [::1]
  fcntl(fd, F_SETFD, FD_CLOEXEC);                       // don't leak the listener to subprocesses or across execv
  int one=1; setsockopt(fd,SOL_SOCKET,SO_REUSEADDR,&one,sizeof one);
  struct sockaddr_in a; memset(&a,0,sizeof a);
  a.sin_family=AF_INET; a.sin_port=htons((uint16_t)port);
  a.sin_addr.s_addr=htonl(INADDR_LOOPBACK);             // localhost ONLY — never exposed to the LAN
  struct sockaddr_in6 b; memset(&b,0,sizeof b);
  b.sin6_family=AF_INET6; b.sin6_port=htons((uint16_t)port); b.sin6_addr=in6addr_loopback;
  if (six) setsockopt(fd,IPPROTO_IPV6,IPV6_V6ONLY,&one,sizeof one);
  if (bind(fd, six?(struct sockaddr*)&b:(struct sockaddr*)&a, six?sizeof b:sizeof a)<0 || listen(fd,128)<0){ int e=errno; close(fd); errno=e; return -1; }
  fcntl(fd,F_SETFL,O_NONBLOCK);                         // a caller that gives up before accept() must not hold the loop
  return fd;
}
// [::1] is tried at the start and then every 5 s until pccd has it: just after an update a child of the old
// program can hold it for a moment, and another program that has taken it may end. The log says once why not.
static void listen6_try(void){
  static double next=0; static int said=0;
  if (g_listen6>=0 || now_mono_ns()<next) return;
  next=now_mono_ns()+5e9;
  if ((g_listen6=listen_open(opt_port,1))>=0){ if (said) fprintf(stderr,"[pccd] listening on [::1]:%d now\n",opt_port); return; }
  if (said) return;
  said=1;
  if (errno==EADDRINUSE) fprintf(stderr,"[pccd] cannot listen on [::1]:%d: %s. A browser that asks for http://localhost:%d there gets the answer of that other program\n",opt_port,strerror(errno),opt_port);
  else fprintf(stderr,"[pccd] no [::1] on this computer (%s): listening on 127.0.0.1 only\n",strerror(errno));
}
// Take the connections that are waiting. When every place is in use, the ones that have sent no whole
// request in 250 ms make room; if there is none, the new ones wait in the queue.
static void accept_clients(int lfd){
  double now=now_mono_ns();
  for (int round=0; round<MAXCLI; round++){
    Client *c=NULL;
    for (int i=0;i<MAXCLI && !c;i++) if (g_cli[i].fd<0) c=&g_cli[i];
    if (!c && round==0) for (int i=0;i<MAXCLI;i++) if (!g_cli[i].ws && now-g_cli[i].t0>250e6){ cli_close(&g_cli[i]); c=&g_cli[i]; }
    if (!c) return;
    int fd=accept(lfd,NULL,NULL);
    if (fd<0) return;
    int one=1; setsockopt(fd,IPPROTO_TCP,TCP_NODELAY,&one,sizeof one);   // a line reaches the tab when it is sent
    fcntl(fd,F_SETFD,FD_CLOEXEC); fcntl(fd,F_SETFL,O_NONBLOCK);
    c->fd=fd; c->ws=0; c->len=0; c->t0=now; c->unsent=0; c->more=0;
  }
}
// ---- optional static file server (-w) -------------------------------------------------------------
// Serve the PCC web app from a local directory so it loads over http://localhost:<port> — SAME ORIGIN
// as the bridge, which dodges the mixed-content wall Safari (and strict Chromium) throws up when the
// deployed https:// site tries to reach http://127.0.0.1. Web Serial is unaffected: the app keeps both
// transports; served locally it just prefers the (now same-origin) bridge.
static const char *mime_of(const char *path){
  const char *d = strrchr(path,'.'); if (!d) return "application/octet-stream";
  if (!strcmp(d,".html")) return "text/html; charset=utf-8";
  if (!strcmp(d,".js")||!strcmp(d,".mjs")) return "text/javascript";
  if (!strcmp(d,".css"))  return "text/css";
  if (!strcmp(d,".json")||!strcmp(d,".map")) return "application/json";
  if (!strcmp(d,".webmanifest")) return "application/manifest+json";
  if (!strcmp(d,".wasm")) return "application/wasm";       // must be exact for streaming compile
  if (!strcmp(d,".woff2"))return "font/woff2";
  if (!strcmp(d,".woff")) return "font/woff";
  if (!strcmp(d,".png"))  return "image/png";
  if (!strcmp(d,".svg"))  return "image/svg+xml";
  if (!strcmp(d,".ico"))  return "image/x-icon";
  return "application/octet-stream";                       // .bin (tzmap/tzrules) etc.
}
static void http_simple(Client *c, const char *status, const char *type, const char *body){
  char h[512]; int n=snprintf(h,sizeof h,
    "HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %zu\r\nConnection: close\r\n\r\n%s",
    status,type,strlen(body),body);
  if (n>0 && n<(int)sizeof h && send(c->fd,h,(size_t)n,MSG_DONTWAIT)<0){ /* it has gone */ }
  cli_close(c);
}
// GET <reqpath> from opt_webroot. reqpath is caller-validated (leading '/', no ".."). Streams so the
// 12 MB tzmap doesn't need buffering. Runs in the answering child, where the socket may block.
// Serve the verified Pages overlay if one is active, else the bundled app. ONE switch, so every asset
// (index.html + emu/*) always comes from the SAME tree — a request never mixes overlay and bundle.
static const char *web_serve_root(void){ return g_weblive[0] ? g_weblive : opt_webroot; }
// 1 when `full` lies in `root` once every link on the way is resolved. The last part of a path is opened without
// following a link; a folder further up could still be one, and lead out of the app's folder.
static int within(const char *root, const char *full){
  char *r=realpath(root,NULL), *f=r?realpath(full,NULL):NULL; int ok=0;
  if (f){ size_t n=strlen(r); ok = !strncmp(r,f,n) && (f[n]=='/' || (n && r[n-1]=='/')); }
  free(r); free(f); return ok;
}
static void serve_file(Client *c, const char *reqpath){
  const char *rp = reqpath[1]?reqpath:"/index.html";
  char full[5200];
  snprintf(full,sizeof full,"%s%s",web_serve_root(), rp);
  int fd = within(web_serve_root(),full) ? open(full,O_RDONLY|O_NOFOLLOW) : -1;
  if (fd<0 && g_weblive[0] && opt_webroot){   // overlay file missing (e.g. the brief mid-swap window) → serve the bundle
    snprintf(full,sizeof full,"%s%s",opt_webroot, rp);
    fd = within(opt_webroot,full) ? open(full,O_RDONLY|O_NOFOLLOW) : -1;
  }
  if (fd<0){ http_simple(c,"404 Not Found","text/plain","not found\n"); return; }
  struct stat st;
  if (fstat(fd,&st)!=0 || !S_ISREG(st.st_mode)){ close(fd); http_simple(c,"404 Not Found","text/plain","not found\n"); return; }
  char hdr[512];
  int hn=snprintf(hdr,sizeof hdr,
    "HTTP/1.1 200 OK\r\nContent-Type: %s\r\nContent-Length: %lld\r\n%sConnection: close\r\n\r\n",
    mime_of(full),(long long)st.st_size,
    strstr(full,".html")?"Cache-Control: no-cache\r\nX-Frame-Options: DENY\r\n":"");   // index stays fresh (assets are ?v-versioned), and no other page can frame it
  if (write_all(c->fd,hdr,(size_t)hn)==0){
    char buf[65536]; ssize_t r;
    while ((r=read(fd,buf,sizeof buf))>0 && write_all(c->fd,buf,(size_t)r)==0){}
  }
  close(fd); cli_close(c);
}

// The value of a request header. Only header lines count: not the address in the request line and not a
// posted body, whatever they hold. `out` gets the first value, with anything but printable characters
// turned into '?'; the return value is how many such lines there are.
static int req_header(const char *buf, const char *name, char *out, size_t cap){
  int found=0; size_t nl=strlen(name); out[0]=0;
  const char *p=strchr(buf,'\n');
  while (p && *++p && *p!='\r' && *p!='\n'){             // an empty line ends the headers
    const char *e=strchr(p,'\n'), *end = e ? e : p+strlen(p);
    if (end-p>(long)nl && p[nl]==':' && !strncasecmp(p,name,nl) && !found++){
      const char *v=p+nl+1; size_t o=0;
      while (v<end && (*v==' ' || *v=='\t')) v++;
      while (end>v && (end[-1]=='\r' || end[-1]==' ' || end[-1]=='\t')) end--;
      for (; v<end && o+1<cap; v++) out[o++] = (*v>=0x20 && *v<0x7f) ? *v : '?';
      out[o]=0;
    }
    p=e;
  }
  return found;
}
// This computer, by the names a browser here uses for it, with or without a port.
static int host_local(const char *h){
  static const char *me[] = { "localhost", "127.0.0.1", "[::1]" };
  for (unsigned i=0;i<sizeof me/sizeof *me;i++){ size_t n=strlen(me[i]);
    if (strncasecmp(h,me[i],n)) continue;
    if (!h[n]) return 1;
    if (h[n]==':' && !h[n+1+strspn(h+n+1,"0123456789")]) return 1; }
  return 0;
}
// The Host a request was sent to. A page on another site can give this computer's address a name of its own;
// its requests then count as same-origin in the browser, but they carry that name. No Host at all is a
// program, not a browser.
static int host_ok(const char *h){ return !*h || host_local(h); }
// A WebSocket handshake is NOT gated by the same-origin policy: any web page can open ws://127.0.0.1, so
// listening on this computer alone doesn't stop another site from driving the clock or starting an update.
// Accepted: no Origin (a program), a page of this computer (ours, or a dev server), or the hosted app.
static int origin_ok(const char *o){
  if (!*o) return 1;
  if (!strcmp(o,"https://pcc.ptrl.ws")) return 1;        // the app's canonical home
  if (!strcmp(o,"https://peterlewis.github.io")) return 1; // pre-domain pages still cached out there
  return (!strncmp(o,"http://",7) && host_local(o+7)) || (!strncmp(o,"https://",8) && host_local(o+8));
}

// Quote a string as a single POSIX-sh word ('...', with embedded ' escaped as '\''), so a path or URL
// containing a quote or shell metacharacter can't break out of a command an update or a refresh runs.
static void shq(char *out, size_t cap, const char *in){
  size_t o=0; if (o+1<cap) out[o++]='\'';
  for (; *in; in++){
    if (*in=='\''){ const char *e="'\\''"; while (*e && o+1<cap) out[o++]=*e++; }
    else if (o+1<cap) out[o++]=*in;
  }
  if (o+1<cap) out[o++]='\'';
  out[o<cap?o:cap-1]=0;
}

// CORS for what is private to this machine (the clock's drive, the recorded sky and position): echo an
// allowed Origin (the hosted app, loopback dev servers) instead of "*", so any other page open in the
// browser can't read config.txt or where the clock has been. Same-origin requests need no header at all.
static void cors_allow(const Client *c, char *out, size_t cap){
  char o[200]; req_header(c->buf,"Origin",o,sizeof o);
  if (o[0] && origin_ok(o)) snprintf(out,cap,"Access-Control-Allow-Origin: %s\r\nVary: Origin\r\n",o);
  else snprintf(out,cap,"Vary: Origin\r\n");
}
// Response with a body of known length (the /drive answers), CORS-allowed to the app's own origins.
static void http_cors(Client *c, const char *status, const char *type, const char *extra, const char *body, size_t blen){
  char acao[300]; cors_allow(c,acao,sizeof acao);
  char h[900]; int n=snprintf(h,sizeof h,
    "HTTP/1.1 %s\r\nContent-Type: %s\r\n%sAccess-Control-Expose-Headers: X-Mtime, X-Version\r\n"
    "Cache-Control: no-store\r\n%sContent-Length: %zu\r\nConnection: close\r\n\r\n",status,type,acao,extra?extra:"",blen);
  if (write_all(c->fd,h,(size_t)n)==0) write_all(c->fd,body,blen);
  cli_close(c);
}
static int write_all(int fd, const char *b, size_t n){
  while (n){ ssize_t w=write(fd,b,n); if (w<=0) return -1; b+=w; n-=(size_t)w; }
  return 0;
}
// GET /history?series=S&format=F[&from=E&to=E] — the record in formats other tools read, streamed (a
// year of 1 Hz rows is far too big to build in memory), every row, no decimation:
//   series=phase  format=stable32  `MJD y` — the free-running crystal's fractional frequency per second
//                                  (C-row DWT ticks x 12.5 ns), Stable32 frequency data with time tags
//   series=timing format=chrony    chrony refclocks.log layout: date, time, refid PCC, offset as sent to
//                                  chrony's SOCK refclock (true - system, s), jitter as dispersion
//   any series    format=csv       the raw rows of that series (timing T, sky/sats S, pos P, phase C)
// Default window: the last 24 h. Returns 0 if it answered, -1 for a series/format it doesn't know.
static int hist_export(Client *c, const char *series, const char *format, double from, double to){
  char typ = !strcmp(series,"phase") ? 'C' : !strcmp(series,"timing") ? 'T' : !strcmp(series,"pos") ? 'P'
           : (!strcmp(series,"sats") || !strcmp(series,"sky")) ? 'S' : 0;
  int fmt = !strcmp(format,"stable32") ? 1 : !strcmp(format,"chrony") ? 2 : !strcmp(format,"csv") ? 3 : 0;
  if (!typ || !fmt || (fmt==1 && typ!='C') || (fmt==2 && typ!='T')) return -1;
  double nowt=(double)time(NULL);
  if (!isfinite(from) || !isfinite(to)) return -1;
  if (to<=0 || to>nowt+86400) to=nowt;
  if (from<=0) from=to-86400;
  double span_max=(double)(opt_retain>0?opt_retain:400)*86400.0;
  if (to-from>span_max) from=to-span_max;
  if (to<=from) return -1;
  char d0[16], d1[16], fname[96], acao[300], h[900];
  hist_day_of((time_t)from,d0,sizeof d0); hist_day_of((time_t)to,d1,sizeof d1);
  snprintf(fname,sizeof fname,"pccd-%s-%s%s%s.%s",series,d0,strcmp(d0,d1)?"_":"",strcmp(d0,d1)?d1:"",fmt==3?"csv":fmt==2?"log":"txt");
  cors_allow(c,acao,sizeof acao);
  int hn=snprintf(h,sizeof h,"HTTP/1.1 200 OK\r\nContent-Type: %s\r\n%sContent-Disposition: attachment; filename=\"%s\"\r\n"
    "Cache-Control: no-store\r\nConnection: close\r\n\r\n", fmt==3?"text/csv":"text/plain; charset=utf-8", acao, fname);
  if (write_all(c->fd,h,(size_t)hn)!=0){ close(c->fd); c->fd=-1; return 0; }
  size_t cap=65536, o=0; char *buf=malloc(cap); if (!buf){ close(c->fd); c->fd=-1; return 0; }
  static const char *chead =
    "=======================================================================\n"
    "   Date (UTC) Time         Refid  DP L P  Raw offset   Cooked offset      Disp.\n"
    "=======================================================================\n";
  static const char *csvhead[] = { "t,off_us,jit_us,ppm,temp_c", "t,fix,used,hdop,sats", "t,lat,lon,alt,hdop,pdop,vdop,fix,used", "t,dwt_ticks,residual_ns" };
  if (fmt==2) o+=(size_t)snprintf(buf+o,cap-o,"%s",chead);
  if (fmt==3) o+=(size_t)snprintf(buf+o,cap-o,"%s\n",csvhead[typ=='T'?0:typ=='S'?1:typ=='P'?2:3]);
  int dead=0;
  for (time_t d=(time_t)from-((time_t)from%86400); d<=(time_t)to && !dead; d+=86400){
    char day[16]; hist_day_of(d,day,sizeof day);
    int piped; FILE *fp=hist_open_day(day,&piped); if (!fp) continue;
    char ln[2048];
    while (fgets(ln,sizeof ln,fp)){
      if (ln[0]!=typ || ln[1]!=',') continue;
      double t=atof(ln+2); if (!(t>=from && t<=to)) continue;
      if (o+512 > cap){ if (write_all(c->fd,buf,o)!=0){ dead=1; break; } o=0; }
      if (fmt==1){
        long ticks; if (sscanf(ln,"C,%*f,%ld,",&ticks)!=1) continue;      // empty DWT field = a gap: no row
        o+=(size_t)snprintf(buf+o,cap-o,"%.6f %.6e\n",40587.0+t/86400.0,(double)ticks*12.5e-9);
      } else if (fmt==2){
        double off,jit; if (sscanf(ln,"T,%*f,%lf,%lf",&off,&jit)!=2) continue;
        time_t ts=(time_t)t; struct tm tm; gmtime_r(&ts,&tm);
        o+=(size_t)snprintf(buf+o,cap-o,"%04d-%02d-%02d %02d:%02d:%02d.000 %-5s %3d %c %d %13.6e %13.6e %10.3e\n",
          tm.tm_year+1900,tm.tm_mon+1,tm.tm_mday,tm.tm_hour,tm.tm_min,tm.tm_sec,"PCC",0,'N',1,off*1e-6,off*1e-6,jit*1e-6);
      } else {
        size_t sl=strcspn(ln+2,"\r\n"); if (o+sl+4 > cap){ if (write_all(c->fd,buf,o)!=0){ dead=1; break; } o=0; }
        if (sl+4 > cap) continue;
        memcpy(buf+o,ln+2,sl); o+=sl; buf[o++]='\n';
      }
    }
    hist_close_day(fp,piped);
  }
  if (!dead && o) write_all(c->fd,buf,o);
  free(buf); close(c->fd); c->fd=-1;
  return 0;
}
// A posted body: where it starts and how long it says it is (-1: it does not say, or it cannot fit).
static long req_body(const Client *c, size_t *at){
  const char *he=strstr(c->buf,"\r\n\r\n"); *at = he ? (size_t)(he-c->buf)+4 : 0;
  char v[24]; size_t n = req_header(c->buf,"Content-Length",v,sizeof v) ? strspn(v,"0123456789") : 0;
  long cl = n && !v[n] && n<sizeof v-1 ? atol(v) : -1;
  return (!he || cl<0 || cl > (long)(sizeof c->buf - *at - 1)) ? -1 : cl;
}
// 1 while part of it is still on its way (the 8 s limit on a request bounds the wait).
static int body_missing(const Client *c){ size_t at; long cl=req_body(c,&at); return cl>=0 && (long)c->len-(long)at < cl; }
static void http_say(Client *c, const char *status, const char *text){ http_cors(c,status,"text/plain",NULL,text,strlen(text)); }
// /drive?file=<name>: GET sends the file, with its mtime (X-Mtime, epoch seconds) and a version that changes
// with its text (X-Version). POST puts the request body in place of config.txt. It needs an allowed Origin,
// which every browser sends with a POST: another site must never rewrite the clock's config. With
// &was=<version> it is stored only if the file is still the one the caller read; the clock's menu may have
// changed it since.
static void drive_request(Client *c, const char *method, const char *want, const char *q){
  char full[1400], ver[41]; size_t n, hl=0; long cl=0; struct stat st; int save=!strcmp(method,"POST");
  if (save){
    char o[200]; req_header(c->buf,"Origin",o,sizeof o);
    if (!o[0] || !origin_ok(o)){ http_say(c,"403 Forbidden","cross-origin write rejected\n"); return; }   // the loop has turned it away already, and said so
    if (strcasecmp(want,"config.txt")){ http_say(c,"403 Forbidden","only config.txt is writable\n"); return; }
    if ((cl=req_body(c,&hl))<0){ http_say(c,"413 Payload Too Large","config.txt: its length is missing, or too large\n"); return; }
    drive_lock();
  }
  if (drive_resolve(want,full,sizeof full)!=0){ http_say(c,"404 Not Found","no such file on the clock drive\n"); return; }
  char *now=drive_read(full,&n,&st);
  if (!now){ http_say(c,"404 Not Found","unreadable\n"); return; }
  sha1_hex(now,n,ver);
  if (!save){
    char extra[120]; snprintf(extra,sizeof extra,"X-Mtime: %lld\r\nX-Version: %s\r\n",(long long)st.st_mtime,ver);
    const char *dot=strrchr(full,'.');
    http_cors(c,"200 OK",(dot && !strcasecmp(dot,".txt"))?"text/plain; charset=utf-8":"application/octet-stream",extra,now,n);
    free(now); return;
  }
  const char *was=qval(q,"was"), *text=c->buf+hl;
  if (was && (strncmp(was,ver,40) || (was[40] && was[40]!='&'))){ http_say(c,"409 Conflict","config.txt has changed since it was read\n"); return; }
  int kept=1;
  if ((size_t)cl!=n || memcmp(now,text,n)){
    int e=cfg_store(full,now,n,text,(size_t)cl,&kept);
    if (e){ char m[200]; snprintf(m,sizeof m,"config.txt was not saved: %s\n",strerror(e)); fprintf(stderr,"[pccd] %s",m); http_say(c,"500 Internal Server Error",m); return; }
    fprintf(stderr,"[pccd] wrote %ld bytes to %s\n",cl,full);
    sha1_hex(text,(size_t)cl,ver);
  }
  char body[160]; int bn=snprintf(body,sizeof body,"{\"ok\":true,\"bytes\":%ld,\"version\":\"%s\",\"backup\":%s}",cl,ver,kept?"true":"false");
  http_cors(c,"200 OK","application/json",NULL,body,(size_t)bn);
}
// Say who was turned away, at most once a minute: a page can ask thousands of times.
static void refused(const char *what, const char *who){
  static double last=0; double now=now_mono_ns();
  if (last && now-last<60e9) return;
  last=now; fprintf(stderr,"[pccd] refused %s %s\n",what,who);
}
// Fork a child to answer one client, so a long read or a slow client never holds up the timing loop.
// Returns 1 in the child (answer, then _exit) and 0 in the parent, where nothing is left to do: the child
// has the socket, or the client was told to try again. The child starts with a copy of everything the
// loop knows, so /health and /raw are as good from there. A client that takes nothing for READER_S is left, and
// an answer that is still being worked out after ANSWER_S is given up. There is room for MAXKID of them, of
// which /health alone (quick) may take the last ones: see MAXBIG.
static int respond_detached(Client *c, int drive, int quick){
  int d=0; if (drive) while (d<MAXDRV && g_drv[d]) d++;
  int room = g_kids<(quick?MAXKID:MAXBIG) && d<MAXDRV;
  if (!room) refused("a request:","every place for an answer is in use");
  pid_t k = room ? fork() : -1;
  if (k<0){ http_simple(c,"503 Service Unavailable","text/plain","busy: try again\n"); return 0; }
  if (k>0){ g_kids++; if (drive) g_drv[d]=k; cli_close(c); return 0; }
  child_init(c->fd);
  fcntl(c->fd,F_SETFL,0);
  struct timeval tv={READER_S,0}; setsockopt(c->fd,SOL_SOCKET,SO_SNDTIMEO,&tv,sizeof tv);
  struct rlimit cpu={ANSWER_S,ANSWER_S}; setrlimit(RLIMIT_CPU,&cpu);
  return 1;
}
// GET /history: the stream (series=stream), an export (format=), or the decimated rows. Always answers
// and closes c->fd.
static void history_respond(Client *c, const char *q){
  // The full stream: series=stream is the record as kept (REVIEW's replay source, at most 24 h a request);
  // with format=nmea it is a plain-NMEA download over any window inside the retention.
  { const char *sv = qval(q,"series");
    if (sv && !strncmp(sv,"stream",6) && (sv[6]==0 || sv[6]=='&')){
      const char *fv=qval(q,"format"); int nmea = fv && !strncmp(fv,"nmea",4);
      char f[40]; const char *p; double from=0, to=0, nowt=(double)time(NULL);
      if ((p=qval(q,"from"))){ snprintf(f,sizeof f,"%.30s",p); from=atof(f); }
      if ((p=qval(q,"to")))  { snprintf(f,sizeof f,"%.30s",p); to=atof(f); }
      if (!isfinite(from) || !isfinite(to) || !opt_hist || opt_raw_days<=0){ http_cors(c,"404 Not Found","text/plain",NULL,"no full-stream record\n",22); return; }
      if (to<=0 || to>nowt+3600) to=nowt;
      if (from<=0) from=to-3600;
      double span = nmea ? (double)opt_raw_days*86400.0 : 86400.0;
      if (to-from>span) from=to-span;
      if (from>to) from=to;                                    // some computers count hours from such a time without end
      char d0[16], acao[300], h[900]; raw_hour_of((time_t)from,d0,sizeof d0); cors_allow(c,acao,sizeof acao);
      int hn = nmea
        ? snprintf(h,sizeof h,"HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\n%sContent-Disposition: attachment; filename=\"pccd-%s.nmea\"\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",acao,d0)
        : snprintf(h,sizeof h,"HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\n%sCache-Control: no-store\r\nConnection: close\r\n\r\n",acao);
      if (write_all(c->fd,h,(size_t)hn)==0) raw_export(c->fd,from,to,nmea);
      close(c->fd); c->fd=-1; return;
    } }
  if (qval(q,"format")){
    char series[12]="timing", format[12]="", f[40]; const char *p; double from=0, to=0;
    if ((p=qval(q,"series"))){ size_t n=0; while(p[n]&&p[n]!='&'&&n<sizeof series-1){series[n]=p[n];n++;} series[n]=0; }
    if ((p=qval(q,"format"))){ size_t n=0; while(p[n]&&p[n]!='&'&&n<sizeof format-1){format[n]=p[n];n++;} format[n]=0; }
    if ((p=qval(q,"from"))){ snprintf(f,sizeof f,"%.30s",p); from=atof(f); }
    if ((p=qval(q,"to")))  { snprintf(f,sizeof f,"%.30s",p); to=atof(f); }
    if (!opt_hist || hist_export(c,series,format,from,to)!=0){
      static const char *m="export: series=phase&format=stable32, series=timing&format=chrony, or format=csv\n";
      http_cors(c,"400 Bad Request","text/plain",NULL,m,strlen(m));
    }
    return;
  }
  {
    // decimated archive readout — the hosted app charts it too, but only the app's origins may read it:
    // the sats and pos series say where this machine is
    size_t blen=0;
    char *body = opt_hist ? hist_query(q?q:"",&blen) : NULL;
    if (!body){ http_simple(c,"404 Not Found","text/plain","no history\n"); return; }
    char acao[300]; cors_allow(c,acao,sizeof acao);
    char hdr[512];
    int hn=snprintf(hdr,sizeof hdr,
      "HTTP/1.1 200 OK\r\nContent-Type: text/csv\r\n%s"
      "Content-Length: %zu\r\nConnection: close\r\n\r\n",acao,blen);
    if (write_all(c->fd,hdr,(size_t)hn)==0) write_all(c->fd,body,blen);
    free(body); cli_close(c); return;
  }
}
static void http_answer(Client *c, const char *method, char *path);
// One HTTP request per plain connection. The loop does the WebSocket upgrade itself; a child answers the rest.
static void http_or_upgrade(Client *c){
  c->buf[c->len]=0;
  if (!strstr(c->buf,"\r\n\r\n")) return;               // wait for full headers
  char host[120], org[200], k[41];
  if (req_header(c->buf,"Host",host,sizeof host)>1 || !host_ok(host)){
    refused("a request for host",host);
    http_simple(c,"403 Forbidden","text/plain","pccd answers at http://localhost only\n"); return;
  }
  if (req_header(c->buf,"Sec-WebSocket-Key",k,sizeof k)){
    // Another site's page stops here, before the upgrade.
    if (req_header(c->buf,"Origin",org,sizeof org)>1 || !origin_ok(org)){
      refused("a websocket from origin",org);
      http_simple(c,"403 Forbidden","text/plain","cross-origin websocket rejected\n"); return;
    }
    char cat[128]; snprintf(cat,sizeof cat,"%s258EAFA5-E914-47DA-95CA-C5AB0DC85B11",k);
    unsigned char sha[20];
    sha1((const unsigned char*)cat,strlen(cat),sha);
    char acc[64]; b64(sha,20,acc);
    char resp[256];
    int n=snprintf(resp,sizeof resp,
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
      "Sec-WebSocket-Accept: %s\r\n\r\n",acc);
    int tabs=0; for (int j=0;j<MAXCLI;j++) if (g_cli[j].fd>=0 && g_cli[j].ws) tabs++;
    if (tabs>=MAXWS){ refused("a tab:","every place for a tab is in use"); http_simple(c,"503 Service Unavailable","text/plain","too many tabs\n"); return; }
    if (send(c->fd,resp,(size_t)n,MSG_DONTWAIT)!=n){ cli_close(c); return; }
    c->ws=1; c->len=0;
    int room=512*1024; setsockopt(c->fd,SOL_SOCKET,SO_SNDBUF,&room,sizeof room);   // ten minutes of lines for a tab that has stopped reading; then it is dropped
    char hello[600]; snprintf(hello,sizeof hello,"#PCCD v1 device=%s",g_devpath);
    ws_send_text(c,hello,(int)strlen(hello));
    fprintf(stderr,"[pccd] websocket client connected\n");
    return;
  }
  // Parse the request line: "<METHOD> <path> HTTP/1.1".
  char method[8]="", path[1024]; path[0]=0;
  { const char *p=c->buf, *sp=strchr(p,' ');
    if (sp && sp-p>0 && sp-p<(long)sizeof method){
      memcpy(method,p,(size_t)(sp-p)); method[sp-p]=0;
      const char *p2=sp+1, *sp2=strchr(p2,' ');
      int len = sp2 ? (int)(sp2-p2) : 0;
      if (len>0 && len<(int)sizeof path){ memcpy(path,p2,(size_t)len); path[len]=0; }
    } }
  // A save from another site's page stops here, in the loop, which knows what it has said in the last minute.
  // A child for each request would write a line for each.
  if (!strcmp(method,"POST") && !strncmp(path,"/drive",6) && (req_header(c->buf,"Origin",org,sizeof org)!=1 || !origin_ok(org))){
    refused("a write to the clock's drive from origin",org[0]?org:"(none)");
    http_simple(c,"403 Forbidden","text/plain","cross-origin write rejected\n"); return;
  }
  if (!strcmp(method,"POST") && body_missing(c)) return;    // the rest of the body is still on its way
  if (!strncmp(path,"/history",8)) raw_flush();             // the child reads what we have written
  if (!respond_detached(c,!strncmp(path,"/drive",6),!strncmp(path,"/health",7))) return;
  http_answer(c,method,path);
  _exit(0);                                                 // not exit(): the stdio buffers belong to the parent
}
// Any answer but a WebSocket: /health, the record, /raw, the clock's drive, a served file (-w), or a short
// status page. Runs in the child that respond_detached() made, and always closes c->fd.
static void http_answer(Client *c, const char *method, char *path){
  char *q=strchr(path,'?'); if (q) *q++=0;                  // split off the query string (q = params or NULL)
  if (!strcmp(method,"OPTIONS")){                           // CORS preflight (a browser may send one before POST /drive)
    char acao[300]; cors_allow(c,acao,sizeof acao);         // only the app's own origins get a yes
    char r[700]; int rn=snprintf(r,sizeof r,"HTTP/1.1 204 No Content\r\n%sAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
      "Access-Control-Allow-Headers: Content-Type\r\n%sAccess-Control-Max-Age: 600\r\n"
      "Content-Length: 0\r\nConnection: close\r\n\r\n", acao,
      strstr(acao,"Allow-Origin") ? "Access-Control-Allow-Private-Network: true\r\n" : "");
    write_all(c->fd,r,(size_t)rn); cli_close(c); return;
  }
  if (!strcmp(path,"/drive")){
    const char *fn=qval(q,"file"); char want[80]="";
    if (fn){ size_t n=0; while (fn[n] && fn[n]!='&' && n<sizeof want-1){ want[n]=fn[n]; n++; } want[n]=0; }
    if (!want[0]){ static char body[32768]; drive_list_json(body,sizeof body); http_cors(c,"200 OK","application/json",NULL,body,strlen(body)); return; }
    drive_request(c,method,want,q); return;
  }
  // Any /history answer may read a lot (a day of the stream, a year of C rows, ARCHIVE · ALL through 70-odd
  // gzips) and write a lot: 0.2-0.9 s on a Mac, several seconds on a Pi.
  if (!strncmp(path,"/history",8)){ history_respond(c,q); return; }
  if (!strncmp(path,"/raw",4)){
    // In-memory pre-gate raw samples, oldest->newest CSV `t,off_us`. Feeds the SIGNAL PATH panel's
    // REAL source. n=<count> caps the window (default = all held, ~600). The app's origins only, like /history.
    long n = raw_cnt; const char *pp;
    if ((pp=qval(q,"n"))) { long v=atol(pp); if (v>0 && v<n) n=v; }   // exact-key parse (not substring)
    size_t cap = (size_t)n*28 + 32; char *body=malloc(cap); if(!body){ http_simple(c,"500 Internal Server Error","text/plain","oom\n"); return; }
    size_t o=0; o+=snprintf(body+o,cap-o,"t,off_us\n");
    int start = raw_cnt - (int)n;   // index within the logical oldest..newest sequence
    for (int k=start; k<raw_cnt; k++){
      int idx = (raw_head - raw_cnt + k + 2*RAW_N) % RAW_N;   // logical k -> physical ring slot
      int r = snprintf(body+o,cap-o,"%u,%.1f\n",(unsigned)raw_ring[idx].t,raw_ring[idx].off_us);
      if (r < 0 || (size_t)r >= cap-o) break;                 // never advance o past what was written
      o += (size_t)r;
    }
    char acao[300]; cors_allow(c,acao,sizeof acao);
    char hdr[512];
    int hn=snprintf(hdr,sizeof hdr,
      "HTTP/1.1 200 OK\r\nContent-Type: text/csv\r\n%s"
      "Content-Length: %zu\r\nConnection: close\r\n\r\n",acao,o);
    if (write_all(c->fd,hdr,(size_t)hn)==0) write_all(c->fd,body,o);
    free(body); cli_close(c); return;
  }
  if (!strncmp(path,"/health",7)){
    // liveness, not just presence: is the tty open, when did the last accepted PPS land, what was
    // it, and how many samples have flowed vs been rejected — so the app can tell a streaming clock
    // from one that unplugged (serial_open:false) or went quiet (last_sample_age_s grows unbounded).
    char json[4800], agebuf[32], offbuf[32], farbuf[32]="null", histbuf[600], drivebuf[2100], dev[1100];
    json_esc(dev,sizeof dev,g_devpath);                         // on a Mac the name holds the serial number that the USB device gives
    if (g_far_n>=FAR_MIN && now_mono_ns()-g_far_mono<10e9) snprintf(farbuf,sizeof farbuf,"%.3f",g_far);   // the computer is out by this much: no pulse is used
    if (g_last_sample_mono>0){
      snprintf(agebuf,sizeof agebuf,"%.3f",(now_mono_ns()-g_last_sample_mono)*1e-9);
      snprintf(offbuf,sizeof offbuf,"%.9f",g_last_offset);
    } else { snprintf(agebuf,sizeof agebuf,"null"); snprintf(offbuf,sizeof offbuf,"null"); }
    hist_summary(histbuf,sizeof histbuf);
    if (g_rec_err[0]){ size_t n=strlen(histbuf); char e[200]; json_esc(e,sizeof e,g_rec_err); snprintf(histbuf+n,sizeof histbuf-n,",\"history_error\":\"%s\"",e); }   // nothing is recorded: the app does it meanwhile
    if (g_drive[0]){ char e[2060]; json_esc(e,sizeof e,g_drive); snprintf(drivebuf,sizeof drivebuf,"\"%s\"",e); }
    else if (g_drive_err[0]){ char e[400]; json_esc(e,sizeof e,g_drive_err); snprintf(drivebuf,sizeof drivebuf,"null,\"drive_error\":\"%s\"",e); }   // mounted, unreadable: the app says so
    else snprintf(drivebuf,sizeof drivebuf,"null");
    snprintf(json,sizeof json,
      "{\"pccd\":1,\"version\":\"" PCCD_VERSTR "\",\"device\":\"%s\",\"chrony\":%s,"
      "\"serial_open\":%s,\"last_sample_age_s\":%s,\"last_offset_s\":%s,\"far_offset_s\":%s,\"sent\":%ld,\"rejected\":%ld,"
      "\"updatable\":%s,\"platform\":\"%s\",\"webrefresh\":%s,\"history\":%s,\"raw\":%d,\"drive\":%s}",
      dev, (g_chrony>=0)?"true":"false",
      g_serial_open?"true":"false", agebuf, offbuf, farbuf, g_nsent, g_nseen-g_nsent,
      g_updatable?"true":"false", PCCD_PLATFORM,
      (opt_webroot && !opt_webroot_flag)?"true":"false",   // this build understands pccd:web-refresh (gates the app's button)
      histbuf, raw_cnt, drivebuf);                           // drive: the mounted CLOCK volume (/drive serves it), or null
    // The app's origins only: open, it would tell any page that pccd runs here, and the drive path
    // (/media/<user>/CLOCK on Linux) names the account.
    char acao[300]; cors_allow(c,acao,sizeof acao);
    char resp[5600];
    int n=snprintf(resp,sizeof resp,
      "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n%s"
      "Content-Length: %zu\r\nConnection: close\r\n\r\n%s",acao,strlen(json),json);
    write_all(c->fd,resp,(size_t)n); cli_close(c); return;
  }
  if (web_serve_root() && path[0]=='/' && !strstr(path,"..")){   // serve the app (same-origin; overlay or bundle)
    serve_file(c,path); return;
  }
  http_simple(c,"200 OK","text/plain",
    "pccd: Precision Clock bridge. WebSocket here; GET /health for status.\n");
}
static void upd_start(int dry, Client *c);                // both with the updates, below; a "pccd:" control frame calls them
// A tab is told when its command was not written to the clock (no clock, or its port takes no more): the first
// one by name, and how many it was when a command of that tab is written again. One frame for a run, and no
// more: the app takes every frame as a sign that the clock is there, and leaves a clock that says nothing for 8 s.
static void cmd_told(Client *c, const char *cmd, int written){
  char f[360]; int n=0;
  if (!written){ if (!c->unsent++) n=snprintf(f,sizeof f,"pccd:command not-sent %s",cmd); }
  else if (c->unsent){ n=snprintf(f,sizeof f,"pccd:command sent-again %ld",c->unsent); c->unsent=0; }
  if (n>0) ws_send_text(c,f,n);
}
static void upd_tell(Client *c, const char *msg);
static void web_progress(Client *cli, const char *msg);
static int  web_refresh(int dry, Client *cli);
// Unmask + deliver client->server text frames: each is a command line for the clock's serial port.
// A turn takes so many frames of a tab: a buffer holds thousands, and the clock's pulse waits for the turn to end.
#define WS_TURN 32
static void ws_read(Client *c, int serial_fd){
  int at=0;
  c->more=0;
  for (int k=0;;k++){
    unsigned char *b=(unsigned char*)c->buf+at; int have=c->len-at;
    if (have<2) break;
    int op = b[0] & 0x0F, masked = b[1]&0x80, plen = b[1]&0x7F, off=2;
    if (plen==126){ if (have<4) break; plen=(b[2]<<8)|b[3]; off=4; }
    else if (plen==127){ cli_close(c); return; }                // no 64-bit frames here
    unsigned char *mask = b+off; if (masked) off+=4;
    if (have < off+plen) break;                                 // partial frame — wait
    if (k==WS_TURN){ c->more=1; break; }
    if (op==0x8){ cli_close(c); return; }                       // close
    if (!(b[0]&0x80) || !op){ cli_close(c); return; }           // a part of a message: no browser cuts one this short, and half a command is another command
    if (op==0x9){                                               // ping -> pong, unmasked (a control frame carries <=125 bytes)
      unsigned char pong[125]; int pl = plen>125 ? 125 : plen;
      for (int i=0;i<pl;i++) pong[i] = masked ? (unsigned char)(b[off+i]^mask[i&3]) : b[off+i];
      ws_send(c,0xA,pong,pl);
      if (c->fd<0) return;
    }
    if (op==0x1){                                              // text: a command line
      // One frame is one line: printable characters only, so nothing in it can end the line or start another.
      char cmd[300]; int n=0;
      for (int i=0;i<plen && n<(int)sizeof cmd-3;i++){ unsigned char ch = masked ? (unsigned char)(b[off+i]^mask[i&3]) : b[off+i]; if (ch>=0x20 && ch<0x7f) cmd[n++]=(char)ch; }
      cmd[n]=0;
      if (n>0){
        if (!strncmp(cmd,"pccd:",5)){                          // bridge control, NOT a clock command
          if      (!strcmp(cmd,"pccd:update"))     upd_start(0,c);
          else if (!strcmp(cmd,"pccd:update-dry")) upd_start(1,c);
          else if (!strcmp(cmd,"pccd:web-refresh")){
            // Never run the fetch inline — it would block the single-threaded poll loop and stall timekeeping.
            // Mark a manual request; the loop forks the worker next iteration and broadcasts the outcome.
            if (opt_webroot_flag || !opt_webroot) web_progress(c,"error web-refresh needs a bundled app (not a -w dev server)");
            else if (g_web_child>0) web_progress(c,"error busy (a refresh is already running)");
            else { g_web_manual=1; web_progress(c,"started"); }
          }
          else { static const char no[]="pccd:update error unknown-control"; ws_send_text(c,no,sizeof no-1); }   // not in the log: a tab could fill it
        } else cmd_told(c,cmd, serial_fd>=0 && clock_send(serial_fd,cmd)>=0);   // a lost port is seen where it is read
      }
    }
    at += off+plen;
  }
  c->len -= at; memmove(c->buf, c->buf+at, (size_t)c->len);
}

// ---- $PMTXTS ------------------------------------------------------------------------------------
// $PMTXTS,seq,epoch,subms,systick,load,calerr,sincecal,temp,flags[,dwt_pps,sof_frame,dwt_sof]*CC
// -1: not a pulse message, or one that did not arrive whole. Its second, its counts and its temperature are then
// not used for anything: a changed digit would put a wrong time into chrony or a wrong row into the recording.
static int parse_pmtxts(const char *line, Pmtxts *o){
  memset(o,0,sizeof *o);                                  // short (non-DWT) sentences leave the ext fields zero
  if (strlen(line)>=512 || !nmea_sum_ok(line)) return -1;
  char body[512]; snprintf(body,sizeof body,"%s",line+1);
  char *star=strchr(body,'*'); if (star) *star=0;
  char *tok[16]; int nt=0; char *s=body+7;              // after "PMTXTS,"
  for (char *p=s; ; p++){ if (*p==','||*p=='\0'){ tok[nt++]=s; int end=(*p=='\0'); *p='\0'; s=p+1; if (end||nt>=16) break; } }
  if (nt < 9) return -1;
  o->seq=strtoul(tok[0],NULL,10); o->epoch=strtoul(tok[1],NULL,10); o->flags=strtol(tok[8],NULL,16);
  o->subms=strtoul(tok[2],NULL,10); o->systick=strtoul(tok[3],NULL,10); o->load=strtoul(tok[4],NULL,10);   // the C row's disciplined residual
  o->calerr=strtol(tok[5],NULL,10); o->temp=strtod(tok[7],NULL);   // RTC cal error + die temp — the history log's ppm/temp columns
  if (nt >= 12){ o->dwt_pps=(uint32_t)strtoul(tok[9],NULL,10); o->sof_frame=(unsigned)strtoul(tok[10],NULL,10);
                 o->dwt_sof=(uint32_t)strtoul(tok[11],NULL,10); o->ext=1; }
  else o->ext=0;
  return 0;
}

static volatile sig_atomic_t g_stop=0;
static void on_sig(int s){ (void)s; g_stop=1; }
// Children that have ended: the two that download (an update, a newer app) leave their exit status for the loop,
// one looked into the clock's drive, one wrote the clock's menu choices, one cleaned up the recordings, and any
// other wrote an answer.
static int   g_web_status = -1, g_upd_status = -1;
static pid_t g_upd_child = 0;
static void reap_children(void){
  int st; pid_t p;
  while ((p=waitpid(-1,&st,WNOHANG))>0){
    if (p==g_web_child){ g_web_child=0; g_web_status = WIFEXITED(st) ? WEXITSTATUS(st) : 3; }
    else if (p==g_upd_child){ g_upd_child=0; g_upd_status = WIFEXITED(st) ? WEXITSTATUS(st) : 3; }
    else if (p==g_drive_child){ g_drive_child=0; if (p!=g_drive_skip) drive_probed(WIFEXITED(st) ? WEXITSTATUS(st) : EIO); }
    else if (p==g_clean_child) g_clean_child=0;
    else if (p==g_cfg_child){ g_cfg_child=0; if (g_cfg_again){ g_cfg_again=0; g_cfg_ask=1; } }
    else { if (g_kids>0) g_kids--; for (int d=0;d<MAXDRV;d++) if (g_drv[d]==p) g_drv[d]=0; }
  }
}

// Absolute, symlink-resolved path of THIS executable → out (returns 0 / -1). The self-update swap and
// the bundled-app lookup both need to know where we actually live on disk.
static int exe_realpath(char *out, size_t cap){
  char exe[4096];
#ifdef __APPLE__
  uint32_t n=sizeof exe; if (_NSGetExecutablePath(exe,&n)!=0) return -1;
#else
  ssize_t k=readlink("/proc/self/exe",exe,sizeof exe-1); if (k<=0) return -1; exe[k]=0;
#endif
  char real[4096]; if (!realpath(exe,real)) return -1;
  if (strlen(real) >= cap) return -1;
  strcpy(out,real); return 0;
}

// If -w wasn't given, look for a PCC web app shipped ALONGSIDE the binary — the release tarball lays
// pccd next to a pcc-web/ dir. Serving it makes localhost:<port> a SAME-ORIGIN home for the app, so
// the bridge WebSocket works in EVERY browser: Safari/Firefox block a hosted https page from reaching
// a ws://127.0.0.1 loopback (mixed content), but a same-origin page dodges that wall entirely.
// Returns a static path buffer or NULL. Checked next to the exe: pcc-web/, then ../share/pcc/web/.
static const char *find_bundled_app(void){
  static char root[4096];
  char real[4096]; if (exe_realpath(real,sizeof real)!=0) return NULL;
  char *slash=strrchr(real,'/'); if(!slash) return NULL; *slash=0;   // -> the exe's directory
  const char *rel[]={ "/pcc-web", "/../share/pcc/web" };
  for (unsigned i=0;i<sizeof rel/sizeof *rel;i++){
    char idx[4300]; struct stat st;
    snprintf(root,sizeof root,"%s%s",real,rel[i]);
    snprintf(idx,sizeof idx,"%s/index.html",root);
    if (stat(idx,&st)==0 && S_ISREG(st.st_mode)) return root;
  }
  return NULL;
}

// ---- self-update ---------------------------------------------------------------------------------
// Compare two "MAJOR.MINOR" versions, ignoring a leading "pccd-v"/"v" and any "+githash" suffix.
// <0 if a<b, 0 equal, >0 if a>b.
static int ver_cmp(const char *a, const char *b){
  while (*a && (*a<'0'||*a>'9')) a++;
  while (*b && (*b<'0'||*b>'9')) b++;
  // MAJOR.MINOR.PATCH — the patch field is REQUIRED: comparing only major.minor made 0.4.1 equal to
  // 0.4, so a patch release read as "already current" and self-update refused to install it.
  // Absent fields stay 0, so "0.4" == "0.4.0" and 0.4.1 > 0.4 as it must.
  int am=0,an=0,ap=0, bm=0,bn=0,bp=0;
  sscanf(a,"%d.%d.%d",&am,&an,&ap); sscanf(b,"%d.%d.%d",&bm,&bn,&bp);
  if (am!=bm) return am-bm;
  if (an!=bn) return an-bn;
  return ap-bp;
}
// One shell command. Nonzero when it fails, or would not fit. Every path in it is quoted by shq().
static int run_sh(const char *fmt, ...) __attribute__((format(printf,1,2)));
static int run_sh(const char *fmt, ...){
  static char cmd[32768]; va_list ap; va_start(ap,fmt); int n=vsnprintf(cmd,sizeof cmd,fmt,ap); va_end(ap);
  return n<0 || n>=(int)sizeof cmd ? -1 : system(cmd);
}
// The commands an update and a refresh need come from the system, not from a PATH someone else can fill.
static void pin_path(void){ setenv("PATH","/usr/bin:/bin:/usr/sbin:/sbin",1); }
// A child that downloads is in a group of its own, so stopping it stops its curl too.
static pid_t worker(int keep){
  pid_t k=fork();
  if (k==0){ setpgid(0,0); child_init(keep); pin_path(); }
  else if (k>0) setpgid(k,k);
  return k;
}
static void worker_stop(pid_t *k){ if (*k>0){ kill(-*k,SIGKILL); kill(*k,SIGKILL); waitpid(*k,NULL,0); *k=0; } }
static void rm_rf(const char *path, int wait){
  pid_t k=fork();
  if (k==0){ child_init(-1); execl("/bin/rm","rm","-rf","--",path,(char*)NULL); _exit(127); }
  if (k>0 && wait) waitpid(k,NULL,0);
}

// An update, in two parts. A child process downloads the release, checks it and unpacks it beside this
// program, while time and recording go on. Then the loop puts it in place (renames, so one moment) and
// starts it in this same process. Whatever fails before that leaves the install as it was.
static char   g_upd_dir[4096] = "";       // where it is unpacked: <this folder>/.pccd-update-XXXXXX
static int    g_upd_fd = -1, g_upd_dry = 0;   // the child's progress lines; its release is only checked, not installed
static int    g_upd_out = -1;             // in that child: where they go. -1 = the terminal (pccd --update)
static Client *g_upd_cli = NULL;          // the tab that asked...
static double g_upd_t0 = 0, g_upd_next = 0;   // ...while it is still the same one; when to say how far the download is
static void upd_tell(Client *c, const char *msg){
  fprintf(stderr,"[pccd] update: %s\n",msg);
  if (c && c->fd>=0){ char f[240]; int n=snprintf(f,sizeof f,"pccd:update %s",msg); ws_send_text(c,f,n); }
}
static void upd_progress(const char *msg){ upd_tell(g_upd_cli && g_upd_cli->t0==g_upd_t0 ? g_upd_cli : NULL, msg); }
static int upd_say(int status, const char *msg){     // in the child: one line, and the status to end with
  if (g_upd_out>=0) dprintf(g_upd_out,"%s\n",msg); else fprintf(stderr,"[pccd] update: %s\n",msg);
  return status;
}
// NULL when this program can be updated and there is a folder to unpack into, else what is wrong.
static const char *upd_prepare(void){
  if (!g_updatable) return PCCD_PLATFORM[0] ? "error not-a-tarball-install (run the downloaded pccd, no -w)" : "error self-update unavailable in this build";
  char self[4096]; if (exe_realpath(self,sizeof self)!=0) return "error cannot-locate-self";
  *strrchr(self,'/')=0;
  if (snprintf(g_upd_dir,sizeof g_upd_dir,"%s/.pccd-update-XXXXXX",self)>=(int)sizeof g_upd_dir || !mkdtemp(g_upd_dir)){
    g_upd_dir[0]=0; return "error cannot write to the folder pccd is in (as root: sudo pccd --update)"; }
  return NULL;
}
static int signed_ok(const char *prog){
#ifdef __APPLE__
  char q[8300], rule[1200]; shq(q,sizeof q,prog); shq(rule,sizeof rule,PCCD_SIGNED_BY);
  return run_sh("/usr/bin/codesign --verify --strict -R=%s %s 2>/dev/null",rule,q)==0;
#else
  (void)prog; return 1;                                       // nothing to check it with: the checksum has to do
#endif
}
// `pccd --check-release DIR`: may the release unpacked in DIR be installed? The first line says why not. An
// update asks this of the new program once its signature is good; dist.sh asks it before it packs a release.
static int release_check(const char *dir){
  char prog[4200], q[8300]; snprintf(prog,sizeof prog,"%s/pccd",dir); shq(q,sizeof q,dir); pin_path();
  if (!signed_ok(prog)){ puts("not-signed (the program does not carry the release signature)"); return 1; }
  if (run_sh("cd %s && [ -z \"$(find . ! -type f ! -type d)\" ] && S=sha256sum && { command -v shasum >/dev/null 2>&1 && S='shasum -a 256'; true; } && "
             "[ \"$(find . -type f ! -path ./pccd -print0 | LC_ALL=C sort -z | xargs -0 $S | $S | cut -c1-64)\" = '" PCCD_BUNDLE "' ]",q)!=0){
    puts("wrong-files (the app or the installer is not the one this program was built with)"); return 1; }
  if (self_test()!=0){ puts("new-binary-failed-selftest"); return 1; }
  return 0;
}
// The child's part. 0 = ready in g_upd_dir (or checked, when only that was asked), 1 = nothing newer, 2 = no.
static int upd_fetch(int dry){
  const char *base=getenv("PCCD_UPDATE_BASE");                 // test seam; unset in production
  if (!base || !*base) base="https://github.com/peterlewis/pcc/releases/latest/download";
  char qb[8300], qd[8300], prog[4200], qp[8300]; shq(qb,sizeof qb,base); shq(qd,sizeof qd,g_upd_dir);
  snprintf(prog,sizeof prog,"%s/pcc/pccd",g_upd_dir); shq(qp,sizeof qp,prog);
  // What an update that was cut short (a power cut) left here goes first.
  run_sh("find %s/.. -maxdepth 1 -type d \\( -name '.pccd-update-*' -o -name '.pccd-web-*' \\) -mmin +60 -exec rm -rf {} +",qd);
  upd_say(0,"downloading");
  if (run_sh("curl -fsSL --proto-redir =https --connect-timeout 10 --max-time 900 --max-filesize 209715200 %s/pccd-%s.tar.gz -o %s/pcc.tgz",qb,PCCD_PLATFORM,qd)!=0)
    return upd_say(2,"error download-failed (need curl + network)");
  // The checksum catches a damaged download. A release always has one, so none means no.
  if (run_sh("curl -fsSL --proto-redir =https --connect-timeout 10 --max-time 30 %s/SHA256SUMS -o %s/SHA256SUMS 2>/dev/null",qb,qd)!=0)
    return upd_say(2,"error sha256sums-unavailable (refusing unverified install)");
  upd_say(0,"verifying");
  if (run_sh("cd %s && H=$(command -v shasum >/dev/null 2>&1 && shasum -a 256 pcc.tgz || sha256sum pcc.tgz) && got=${H%%%% *} && "
             "want=$(awk '/pccd-%s\\.tar\\.gz/{print $1}' SHA256SUMS) && [ -n \"$want\" ] && [ \"$got\" = \"$want\" ]",qd,PCCD_PLATFORM)!=0)
    return upd_say(2,"error sha256-mismatch");
  // Owned by whoever runs this, never by the account the archive names, and writable by no one else.
  if (run_sh("cd %s && tar xzf pcc.tgz --no-same-owner && rm -f pcc.tgz && chmod -R a-s,u=rwX,go=rX pcc && [ -f pcc/pccd ] && [ ! -L pcc/pccd ] && chmod 755 pcc/pccd",qd)!=0)
    return upd_say(2,"error extract-failed");
  if (!signed_ok(prog)) return upd_say(2,"error not-signed (this is not a release of pccd)");
  char cmd[17000], ver[64]="", why[160]="", m[240]; FILE *f;
  snprintf(cmd,sizeof cmd,"%s --version 2>/dev/null",qp);
  if ((f=popen(cmd,"r"))){ if (!fgets(ver,sizeof ver,f)) ver[0]=0; pclose(f); }
  ver[strcspn(ver,"\r\n")]=0;
  if (ver_cmp(ver,PCCD_VERSTR)<=0){ snprintf(m,sizeof m,"already-current (have %s, latest %s)",PCCD_VERSTR,ver[0]?ver:"?"); return upd_say(1,m); }
  snprintf(cmd,sizeof cmd,"%s --check-release %s/pcc 2>/dev/null",qp,qd);
  int st=-1; if ((f=popen(cmd,"r"))){ if (!fgets(why,sizeof why,f)) why[0]=0; st=pclose(f); }
  why[strcspn(why,"\r\n")]=0;
  if (st!=0){ snprintf(m,sizeof m,"error %s",why[0]?why:"new-binary-failed-selftest"); return upd_say(2,m); }
  if (dry){ snprintf(m,sizeof m,"dry-run OK: %s can be replaced by %s",PCCD_VERSTR,ver); return upd_say(0,m); }
  return 0;
}
// Put it in place. Renames only: each file is the old one or the new one at any moment, and what is replaced
// goes into g_upd_dir, to be removed with it. The program before this one stays as pccd.bak until the new one
// has proved itself (main). 0 = the new program is in place.
static int upd_swap(char *self, size_t cap){
  upd_progress("installing");
  char dir[4096], a[4300], b[4300]; struct stat st;
  if (exe_realpath(self,cap)!=0){ upd_progress("error cannot-locate-self"); return -1; }
  snprintf(dir,sizeof dir,"%s",self); *strrchr(dir,'/')=0;
  snprintf(b,sizeof b,"%s.bak",self); unlink(b); if (link(self,b)!=0){ /* best effort: the rename below is what matters */ }
  snprintf(a,sizeof a,"%s/pcc/pccd",g_upd_dir);
  if (rename(a,self)!=0){ upd_progress("error binary-swap-failed"); return -1; }
  // The app goes where it is served from: <dir>/pcc-web, or ../share/pcc/web in a packaged install.
  snprintf(a,sizeof a,"%s/pcc/pcc-web",g_upd_dir); snprintf(b,sizeof b,"%s/old-app",g_upd_dir);
  int had = rename(opt_webroot,b)==0;
  if (rename(a,opt_webroot)!=0){ if (had) rename(b,opt_webroot); upd_progress("warn app-not-swapped (binary updated)"); }
  // An app that was downloaded from Pages would be served in front of the one that has just come.
  snprintf(a,sizeof a,"%s",opt_webroot); char *sl=strrchr(a,'/');
  if (sl){ snprintf(sl,sizeof a-(size_t)(sl-a),"/pcc-web-live"); snprintf(b,sizeof b,"%s/old-live",g_upd_dir); rename(a,b); g_weblive[0]=0; }
  // The installer beside the program is what repairs or removes the service: it has to fit the release.
  snprintf(a,sizeof a,"%s/pcc/install-service.sh",g_upd_dir); snprintf(b,sizeof b,"%s/install-service.sh",dir);
  if (stat(a,&st)==0) rename(a,b);
  return 0;
}
static void upd_clear(int wait){ if (g_upd_dir[0]) rm_rf(g_upd_dir,wait); g_upd_dir[0]=0; }

// UPDATE NOW in the app.
static void upd_start(int dry, Client *c){
  if (g_upd_child>0 || g_upd_fd>=0){ upd_tell(c,"error busy (an update is already running)"); return; }
  const char *no=upd_prepare(); if (no){ upd_tell(c,no); return; }
  int p[2]; if (pipe(p)!=0){ upd_tell(c,"error pipe"); upd_clear(0); return; }
  pid_t k=worker(p[1]);
  if (k==0){ g_upd_out=p[1]; _exit(upd_fetch(dry)); }
  close(p[1]);
  if (k<0){ close(p[0]); upd_tell(c,"error fork-failed"); upd_clear(0); return; }
  fcntl(p[0],F_SETFL,O_NONBLOCK); fcntl(p[0],F_SETFD,FD_CLOEXEC);
  g_upd_fd=p[0]; g_upd_child=k; g_upd_dry=dry; g_upd_status=-1; g_upd_cli=c; g_upd_t0=c->t0; g_upd_next=now_mono_ns()+3e9;
}
// Once a turn: pass its progress on, and finish what it has started.
static void upd_turn(void){
  static char ln[240]; static size_t n=0; char ch; struct stat st; char p[4200], m[60];
  if (g_upd_fd<0) return;
  while (read(g_upd_fd,&ch,1)==1){ if (ch=='\n'){ ln[n]=0; n=0; if (ln[0]) upd_progress(ln); } else if (n<sizeof ln-1) ln[n++]=ch; }
  if (g_upd_status<0){                                         // still at it: say how far the download is
    snprintf(p,sizeof p,"%s/pcc.tgz",g_upd_dir);
    if (now_mono_ns()>g_upd_next && stat(p,&st)==0){ g_upd_next=now_mono_ns()+3e9; snprintf(m,sizeof m,"downloading %.1f MB",(double)st.st_size/1e6); upd_progress(m); }
    return; }
  int status=g_upd_status; g_upd_status=-1; n=0; close(g_upd_fd); g_upd_fd=-1;
  if (status>2) upd_progress("error it ended before it was done (see the log)");
  char self[4096];
  if (status==0 && !g_upd_dry){
    worker_stop(&g_web_child);                                 // it could put an older app back in front of the new one
    if (upd_swap(self,sizeof self)==0){
      upd_progress("done, restarting on the new version");
      // execv keeps the process id, so launchd or systemd goes on with the same job. The long-lived sockets are
      // FD_CLOEXEC: the new image binds the port and opens the clock again.
      raw_flush(); upd_clear(0); drive_wait(); execv(self,g_argv);
      upd_progress("error execv-failed: restart pccd to finish"); } }
  upd_clear(0);
}
// pccd --update: the same in one go. The service that runs this very program goes on with the old one until it
// is restarted, so do that.
static int upd_now(int dry){
  const char *no=upd_prepare(); if (no){ upd_progress(no); return 1; }
  pin_path();
  int st=upd_fetch(dry); char self[4096], q[8300];
  if (st==0 && !dry && upd_swap(self,sizeof self)!=0) st=2;
  upd_clear(1);
  if (st==0 && !dry){ shq(q,sizeof q,self);
#ifdef __APPLE__
    int r=run_sh("launchctl print system/ws.ptrl.pcc.d 2>/dev/null | grep -qF 'program = '%s && launchctl kickstart -k system/ws.ptrl.pcc.d",q);
#else
    int r=run_sh("systemctl cat pccd.service 2>/dev/null | grep -qF 'ExecStart='%s && systemctl restart pccd.service",q);
#endif
    upd_progress(r==0 ? "done, and the service has restarted on it" : "done. Start pccd to run it"); }
  return st==0 || st==1 ? 0 : 1;
}

// ---- Pages app-overlay refresh -------------------------------------------------------------------
// A bundled install serves the app from disk, so a WEB-ONLY fix (no daemon/binary change) can be pulled
// straight from GitHub Pages and swapped under the running daemon — no binary swap, no execv, timekeeping
// never pauses. Integrity: Pages ships app-manifest.sha256 (a SHA256SUMS-style listing build.mjs emits
// over the deployed tree). We fetch it, RE-VALIDATE every path in C, download only changed files, and gate
// the swap on `shasum -c`. Trust rests on HTTPS + your own Pages origin (there is no signature), so it is
// OPT-IN (PCCD_WEB_TRACK) and the bundled app is always left intact as the fallback. Daemon features (new
// endpoints) still ship via a real release; this only tracks the web app.
static void web_progress(Client *cli, const char *msg){
  fprintf(stderr,"[pccd] web-refresh: %s\n",msg);
  if (cli && cli->fd>=0){ char f[240]; int n=snprintf(f,sizeof f,"pccd:web-refresh %s",msg); if (n>0) ws_send_text(cli,f,n); }
}
// Broadcast a web-refresh outcome to every connected WS client (the background worker can't write to the
// requester's socket itself, so the parent reports on its behalf when the child is reaped).
static void web_bcast(const char *msg){
  char f[240]; int n=snprintf(f,sizeof f,"pccd:web-refresh %s",msg); if (n<=0) return;
  for (int i=0;i<MAXCLI;i++) if (g_cli[i].fd>=0 && g_cli[i].ws) ws_send_text(&g_cli[i],f,n);
}
// Validate a fetched manifest before any of it reaches a shell or the filesystem. Every non-blank line must
// be "<64 lowercase hex>  <relpath>" where relpath is a safe relative path: charset [A-Za-z0-9._/-], 1..200
// chars, no leading '/', no ".." and no "//". Reject the WHOLE file on the first bad line (fail closed), and
// cap the count so a hostile listing can't fan out unboundedly. Returns file count (>=1) or -1.
#define WEB_MAX_FILES 512
static int validate_manifest(const char *path){
  FILE *f=fopen(path,"r"); if(!f) return -1;
  char *ln=NULL; size_t cap=0; ssize_t n; int nfiles=0, bad=0;
  // getline (not fgets) gives the exact byte count, so an embedded NUL can't hide traversal bytes past a
  // premature strlen terminator. Reject any line containing a NUL outright, then strip EOL and validate.
  while ((n=getline(&ln,&cap,f))>=0){
    if (memchr(ln,'\0',(size_t)n)){ bad=1; break; }               // embedded NUL → refuse
    while (n>0 && (ln[n-1]=='\n'||ln[n-1]=='\r')) ln[--n]=0;
    if (n==0) continue;                                           // tolerate a trailing blank line
    if (n < 67 || ln[64]!=' ' || ln[65]!=' '){ bad=1; break; }    // 64 hex + two spaces + path
    for (int i=0;i<64;i++){ char c=ln[i]; if (!((c>='0'&&c<='9')||(c>='a'&&c<='f'))){ bad=1; break; } }
    if (bad) break;
    const char *p=ln+66; size_t pl=(size_t)n-66;
    if (pl<1 || pl>200 || p[0]=='/' || strstr(p,"..") || strstr(p,"//")){ bad=1; break; }
    for (size_t i=0;i<pl;i++){ char c=p[i];
      if (!((c>='A'&&c<='Z')||(c>='a'&&c<='z')||(c>='0'&&c<='9')||c=='.'||c=='_'||c=='-'||c=='/')){ bad=1; break; } }
    if (bad) break;
    if (++nfiles > WEB_MAX_FILES){ bad=1; break; }
  }
  free(ln); fclose(f);
  return (bad||nfiles<1) ? -1 : nfiles;
}
// Point serving at the overlay dir if it holds a complete app (index.html + its manifest). Called at boot
// (a prior refresh persists on disk) and after a background worker finishes. Best-effort; no-op otherwise.
static void web_adopt_overlay(int reverify){
  if (!opt_webroot || opt_webroot_flag) return;
  char par[4096]; snprintf(par,sizeof par,"%s",opt_webroot);
  char *sl=strrchr(par,'/'); if(!sl) return; *sl=0;
  char ov[4200],idx[4400],man[4500]; struct stat st;
  snprintf(ov,sizeof ov,"%s/pcc-web-live",par);
  snprintf(idx,sizeof idx,"%s/index.html",ov);
  snprintf(man,sizeof man,"%s/app-manifest.sha256",ov);
  if (!(stat(idx,&st)==0 && S_ISREG(st.st_mode) && stat(man,&st)==0)) return;
  if (reverify){
    // Trust an on-disk overlay only after it re-passes its own manifest — guards a crash-corrupted or
    // locally-tampered overlay persisted from a previous run. A mismatch → ignore it, serve the bundle.
    pin_path();
    char qov[8500]; shq(qov,sizeof qov,ov);
    if (run_sh("cd %s && (shasum -a 256 -c app-manifest.sha256 >/dev/null 2>&1 || sha256sum -c app-manifest.sha256 >/dev/null 2>&1)",qov)!=0){ fprintf(stderr,"[pccd] overlay failed re-verification — ignoring it, serving the bundled app\n"); return; }
  }
  if (strcmp(g_weblive,ov)){ snprintf(g_weblive,sizeof g_weblive,"%s",ov); fprintf(stderr,"[pccd] serving the Pages-tracked app overlay: %s\n",ov); }
}
// Pull a newer app from Pages, verify, atomically swap the overlay dir. dry stops before the swap. Returns
// 0 = refreshed (or dry-run OK), 1 = already-current (no-op), <0 = error (install untouched). Blocking, so
// the daemon runs it in a child process (worker); `pccd --web-refresh` runs it in the foreground.
static int web_refresh(int dry, Client *cli){
  const char *cur = web_serve_root();
  if (!opt_webroot || opt_webroot_flag || !cur){
    web_progress(cli,"error web-refresh needs a bundled app (not a -w dev server)"); return -1;
  }
  pin_path();
  char parent[4096]; snprintf(parent,sizeof parent,"%s",opt_webroot);
  char *sl=strrchr(parent,'/'); if(!sl){ web_progress(cli,"error bad-webroot-path"); return -1; } *sl=0;
  char overlay[4200]; snprintf(overlay,sizeof overlay,"%s/pcc-web-live",parent);
  char tmp[4200]; snprintf(tmp,sizeof tmp,"%s/.pccd-web-XXXXXX",parent);
  if (!mkdtemp(tmp)){ web_progress(cli,"error mkdtemp"); return -1; }
  const char *base=getenv("PCCD_WEB_BASE"); if(!base||!*base) base="https://peterlewis.github.io/pcc";
  char qbase[8500],qtmp[8500],qcur[8500]; shq(qbase,sizeof qbase,base); shq(qtmp,sizeof qtmp,tmp); shq(qcur,sizeof qcur,cur);
  int rc=-1, nfiles=0;
  do {
    web_progress(cli,"checking");
    if (run_sh("curl -fsSL --proto-redir =https --connect-timeout 10 --max-time 30 --max-filesize 5242880 %s/app-manifest.sha256 -o %s/manifest",qbase,qtmp)!=0){ web_progress(cli,"error manifest-unavailable (need network)"); break; }
    // Already serving this exact app? Its manifest is byte-identical → cheap no-op.
    if (run_sh("cmp -s %s/manifest %s/app-manifest.sha256",qtmp,qcur)==0){ web_progress(cli,"already-current"); rc=1; break; }
    { char mpath[4300]; snprintf(mpath,sizeof mpath,"%s/manifest",tmp);
      nfiles=validate_manifest(mpath);
      if (nfiles<0){ web_progress(cli,"error bad-manifest (refusing)"); break; } }
    web_progress(cli,"downloading");
    // Stage the app: reuse a current file whose hash already matches (skips re-fetching the 12 MB tz map for
    // a one-line UI change), else download it. Paths are C-validated and shell-quoted; each fetch is size-
    // and time-capped. C=current app dir, B=Pages base — set once as shell vars.
    if (run_sh(
      "cd %s && C=%s && B=%s && mkdir -p app && ok=1 && tot=0 && "
      "sz(){ stat -f%%z \"$1\" 2>/dev/null || stat -c%%s \"$1\" 2>/dev/null || echo 0; } && "
      "while read h p; do "
        "mkdir -p \"app/$(dirname \"$p\")\" || { ok=0; break; }; "
        "if [ -f \"$C/$p\" ] && [ \"$( (shasum -a 256 \"$C/$p\" 2>/dev/null || sha256sum \"$C/$p\") | cut -c1-64)\" = \"$h\" ]; then "
          "cp \"$C/$p\" \"app/$p\" || { ok=0; break; }; "
        "else "
          "curl -fsSL --proto-redir =https --connect-timeout 10 --max-time 300 --max-filesize 26214400 \"$B/$p\" -o \"app/$p\" || { ok=0; break; }; "
        "fi; "
        "tot=$((tot + $(sz \"app/$p\"))); [ \"$tot\" -gt 67108864 ] && { ok=0; break; }; "  /* aggregate cap: 64 MiB */
      "done < manifest; [ \"$ok\" = 1 ]",
      qtmp, qcur, qbase)!=0){ web_progress(cli,"error download-failed"); break; }
    web_progress(cli,"verifying");
    if (run_sh("cd %s/app && (shasum -a 256 -c ../manifest >/dev/null 2>&1 || sha256sum -c ../manifest >/dev/null 2>&1)",qtmp)!=0){ web_progress(cli,"error verify-failed (sha mismatch)"); break; }
    if (run_sh("cp %s/manifest %s/app/app-manifest.sha256",qtmp,qtmp)!=0){ web_progress(cli,"error stage-manifest-failed"); break; }
    if (dry){ char m[160]; snprintf(m,sizeof m,"dry-run OK — %d files, would refresh from Pages",nfiles); web_progress(cli,m); rc=0; break; }
    // ---- atomic swap: <tmp>/app -> pcc-web-live (same filesystem). The bundled app is never touched. ----
    web_progress(cli,"installing");
    char overold[4300]; snprintf(overold,sizeof overold,"%s.old",overlay); rm_rf(overold,1);
    struct stat st; int had=(stat(overlay,&st)==0);
    if (had && rename(overlay,overold)!=0){ web_progress(cli,"error overlay-stash-failed"); break; }
    char napp[4300]; snprintf(napp,sizeof napp,"%s/app",tmp);
    if (rename(napp,overlay)!=0){ if(had) rename(overold,overlay); web_progress(cli,"error overlay-swap-failed"); break; }
    rm_rf(overold,1);
    snprintf(g_weblive,sizeof g_weblive,"%s",overlay);
    rc=0;
  } while(0);
  rm_rf(tmp,1);                                                  // whatever is left of the staging
  if (rc==0 && !dry) web_progress(cli,"done — reload the app to load it");
  return rc;
}

int main(int argc, char **argv){
  init_mono();
  g_argv = argv;                          // saved for an execv() relaunch after a standalone self-update
  char devbuf[512]={0};   // roomy: /dev/serial/by-id/ symlinks can be long
  int opt_do_update=0, opt_update_dry=0, opt_do_webref=0, opt_webref_dry=0;
  static const char USAGE[] =
    "usage: pccd [-d dev] [-p port] [-s chrony.sock] [-w webroot] [-o trim_s] [-n] [-v] [-r] [-t] [-T] [-h]\n"
    "  -d dev    serial device (default: the clock's own port, found by its USB IDs)\n"
    "  -p port   HTTP/WebSocket port on 127.0.0.1 and [::1], 1..65535 (default 4192)\n"
    "  -s path   chrony SOCK path (default /var/run/chrony.pcc.sock)\n"
    "  -w dir    serve the PCC web app from this dir (same-origin bridge)\n"
    "  -H dir    folder for the recordings (default: this system's place for them, see README; 'off' disables)\n"
    "  -R days   history retention, prune older files at rotation (default 365)\n"
    "  -F days   full-stream retention: every line to and from the clock (default 30; 0 = off)\n"
    "  -o secs   fixed offset trim added to every sample\n"
    "  -n        dry run: compute offsets, never write to chrony\n"
    "  -v        verbose per-sample logging\n"
    "  -r        raw: bypass the sample prefilter\n"
    "  -t        self-test and exit\n"
    "  -T        USB frame-clock probe and exit (macOS)\n"
    "  --no-config-sync  do not write the clock's menu choices into config.txt on its drive\n"
    "  --version print the version and exit\n"
    "  --update  update to the latest release, and restart the service that runs it (tarball installs only)\n"
    "  --web-refresh  pull the latest web app from Pages, verify, swap it in, then exit (bundled installs)\n"
    "  -h        print this help and exit\n";
  for (int i=1;i<argc;i++){
    const char *a=argv[i];
    if (!strcmp(a,"-h") || !strcmp(a,"--help")){ fputs(USAGE,stdout); return 0; }
    else if (!strcmp(a,"--version")){ puts(PCCD_VERSTR); return 0; }
    else if (!strcmp(a,"--update")) opt_do_update=1;
    else if (!strcmp(a,"--no-config-sync")) opt_cfgsync=0;                     // never write the menu's choices into config.txt
    else if (!strcmp(a,"--self-update-dry")) opt_do_update=opt_update_dry=1;   // fetch+verify, but don't swap
    else if (!strcmp(a,"--web-refresh")) opt_do_webref=1;                      // pull the latest app from Pages, then exit
    else if (!strcmp(a,"--web-refresh-dry")) opt_do_webref=opt_webref_dry=1;   // fetch+verify, but don't swap
    else if (!strcmp(a,"-n")) opt_dry=1;
    else if (!strcmp(a,"-v")) opt_verb=1;
    else if (!strcmp(a,"-r")) opt_raw=1;
    else if (!strcmp(a,"-t")) return self_test();
    else if (!strcmp(a,"--check-release") && i+1<argc) return release_check(argv[i+1]);   // dist.sh, and an update
    else if (!strcmp(a,"-T")) return frame_probe();
    else if (!strcmp(a,"-d")||!strcmp(a,"-p")||!strcmp(a,"-s")||!strcmp(a,"-o")||!strcmp(a,"-w")||!strcmp(a,"-H")||!strcmp(a,"-R")||!strcmp(a,"-F")){
      if (i+1>=argc){ fprintf(stderr,"[pccd] missing value for %s\n%s",a,USAGE); return 2; }
      const char *val=argv[++i];
      if (!strcmp(a,"-d")) opt_dev=val;
      else if (!strcmp(a,"-s")) opt_sock=val;
      else if (!strcmp(a,"-o")) opt_trim=atof(val);
      else if (!strcmp(a,"-H")){ if (!strcmp(val,"off")){ opt_hist=NULL; opt_hist_off=1; } else opt_hist=val; }
      else if (!strcmp(a,"-R")){ int r=atoi(val); if (r<1){ fprintf(stderr,"[pccd] invalid -R '%s' (want days >= 1)\n",val); return 2; } opt_retain=r; }
      else if (!strcmp(a,"-F")){ char *end=NULL; long r=strtol(val,&end,10); if (!*val || (end&&*end) || r<0 || r>3650){ fprintf(stderr,"[pccd] invalid -F '%s' (want days 0..3650)\n",val); return 2; } opt_raw_days=(int)r; }
      else if (!strcmp(a,"-w")){ opt_webroot=val; opt_webroot_flag=1; }   // serve the PCC app same-origin (e07d308)
      else {                                              // -p: reject non-numeric / out-of-range ports
        char *end=NULL; long p=strtol(val,&end,10);
        if (!*val || (end && *end) || p<1 || p>65535){
          fprintf(stderr,"[pccd] invalid port '%s' (want 1..65535)\n",val); return 2; }
        opt_port=(int)p;
      }
    }
    else { fprintf(stderr,"[pccd] unknown option %s\n%s",a,USAGE); return 2; }
  }
  if (!opt_webroot) opt_webroot = find_bundled_app();   // release tarball ships pccd next to pcc-web/
  // Opt-in Pages app tracking (PCCD_WEB_TRACK=1/on/yes/true): pull web-only fixes from Pages between
  // releases. OFF by default — a time server shouldn't reach out to the internet unless asked to.
  { const char *wt=getenv("PCCD_WEB_TRACK"); g_web_track = wt && (*wt=='1'||*wt=='o'||*wt=='O'||*wt=='y'||*wt=='Y'||*wt=='t'||*wt=='T'); }
  web_adopt_overlay(1);  // a prior verified refresh persists on disk across restarts (re-verify before trusting)
  // Flight recorder default: the OS data dir (hist_dir_for). Files recorded by an older pccd next to the
  // binary (service installs: /usr/local/pcc/history) move there on first start. If the data dir can't
  // be made, fall back to the old place so recording never stops.
  static char histdef[4200];
  umask((mode_t)(~rec_mode(geteuid()==0,1) & 0777));
  if (!opt_hist && !opt_hist_off){
    char legacy[4200]=""; char self[4096];
    if (exe_realpath(self,sizeof self)==0){ char *sl=strrchr(self,'/'); if (sl){ *sl=0; snprintf(legacy,sizeof legacy,"%s/history",self); } }
#ifdef __APPLE__
    int mac=1;
#else
    int mac=0;
#endif
    if (hist_dir_for(mac, geteuid()==0, getenv("STATE_DIRECTORY"), getenv("XDG_STATE_HOME"), getenv("HOME"), histdef, sizeof histdef)==0 && mkdir_p(histdef)==0){
      opt_hist=histdef;
      if (legacy[0] && strcmp(legacy,histdef)){
        int n=hist_migrate(legacy,histdef);
        if (n>0) fprintf(stderr,"[pccd] flight recorder: moved %d day file%s from %s\n",n,n==1?"":"s",legacy);
      }
    } else if (legacy[0]){ snprintf(histdef,sizeof histdef,"%s",legacy); opt_hist=histdef; }
  }
  // Self-update is allowed only for a real downloaded tarball: platform baked in, app bundled alongside,
  // and no explicit -w (which marks a dev checkout). This keeps a developer's -w daemon untouched.
  g_updatable = PCCD_PLATFORM[0]!=0 && !opt_webroot_flag && (opt_webroot!=NULL);
  if (opt_do_update) return upd_now(opt_update_dry);
  if (opt_do_webref) return web_refresh(opt_webref_dry,NULL) < 0 ? 1 : 0;   // one-shot app refresh (cron/manual)
  // As root: whoever can write this file, or the folder it is in, is root too at the next start. Say so.
  { char self[4096]; struct stat st, dt;
    if (geteuid()==0 && exe_realpath(self,sizeof self)==0 && stat(self,&st)==0){
      *strrchr(self,'/')=0;
      if (stat(self,&dt)==0 && (st.st_uid || dt.st_uid || ((st.st_mode|dt.st_mode)&022)))
        fprintf(stderr,"[pccd] another account can replace this program, which runs as root. To stop that: sudo chown -R 0:0 '%s' && sudo chmod -R go-w '%s'\n",self,self); } }
  // A self-update leaves the previous binary at <self>.bak. Reap it only once THIS image proves it can
  // run (port bound + a short grace window below) — if a just-installed binary crashes on boot, launchd
  // never lets it reach that point, so the known-good .bak survives for a manual `mv pccd.bak pccd`.
  char bakpath[4200]=""; double bak_reap_at=0;
  { char self[4096]; if (exe_realpath(self,sizeof self)==0) snprintf(bakpath,sizeof bakpath,"%s.bak",self); }
  pf_sink = pf_emit_chrony;
  signal(SIGINT,on_sig); signal(SIGTERM,on_sig); signal(SIGPIPE,SIG_IGN);
  for (int i=0;i<MAXCLI;i++) g_cli[i].fd=-1;

  { char t[]="/tmp/pccd-lock-XXXXXX"; g_lock=mkstemp(t); if (g_lock>=0){ unlink(t); fcntl(g_lock,F_SETFD,FD_CLOEXEC); } }   // drive_lock()
  // Just after an update, a child of the old program can hold the port for some milliseconds more: try for 3 s.
  for (double end=now_mono_ns()+3e9; (g_listen=listen_open(opt_port,0))<0 && errno==EADDRINUSE && now_mono_ns()<end && !g_stop;) usleep(20000);
  if (g_listen<0){ fprintf(stderr,"[pccd] cannot listen on 127.0.0.1:%d: %s\n",opt_port,strerror(errno)); return 1; }
  listen6_try();
  if (bakpath[0]) bak_reap_at = now_mono_ns() + 15e9;   // port bound → arm the rollback-copy reap
  fprintf(stderr,"[pccd] v" PCCD_VERSTR " — http/ws on http://127.0.0.1:%d  (health: /health)%s\n",opt_port,opt_dry?"  [DRY RUN]":"");
  if (opt_webroot) fprintf(stderr,"[pccd] serving the PCC app from %s\n[pccd]   -> open http://localhost:%d in ANY browser, then CONNECT DEVICE\n",opt_webroot,opt_port);
  if (g_web_track && opt_webroot && !opt_webroot_flag){ g_web_next = now_mono_ns()+30e9; fprintf(stderr,"[pccd] Pages app tracking ON (PCCD_WEB_TRACK) — checking for web-app updates every 6h\n"); }
  else g_web_track = 0;   // tracking needs a bundled app; a -w dev server manages its own files
  if (opt_hist) hist_secure(opt_hist==histdef);
  if (opt_hist) fprintf(stderr,"[pccd] flight recorder: %s (retain %d days; full stream %d days%s; -H off to disable)\n",opt_hist,opt_retain,opt_raw_days,opt_raw_days?"":" = off");
  else fprintf(stderr,"[pccd] no bundled app found next to this binary — open the hosted app in a Chromium\n[pccd]   browser (it will use this bridge), or pass -w <web-dir> to serve the app same-origin\n");

  int sfd=-1, others=0; double next_retry=0;            // others: USB serial ports that are not the clock's
  char line[512]; int li=0, overrun=0;
  Rate rate={80e6,0,0,0}; uint32_t prevDwt=0; int havePrev=0;

  while (!g_stop){
    double t_iter = now_mono_ns();   // spin-guard: iteration start; did_serial gates the floor sleep
    int did_serial = 0;
    if (bakpath[0] && t_iter > bak_reap_at){ unlink(bakpath); bakpath[0]=0; }   // update proven healthy → drop rollback copy
    // A newer app from Pages: asked for in the app, or every six hours when tracking is on. A child fetches,
    // checks and swaps it on disk; the loop then serves it.
    if (g_web_child<=0 && (g_web_manual || (g_web_track && t_iter > g_web_next))){
      pid_t k=worker(-1);
      if (k==0){ int rc=web_refresh(0,NULL); _exit(rc<0?3:(rc==1?2:0)); }
      if (k>0){ g_web_child=k; g_web_next=t_iter+6*3600e9; }            // running; next auto-check in 6 h
      else { g_web_next=t_iter+300e9; if (g_web_manual){ g_web_manual=0; web_bcast("error fork-failed"); } }  // retry in 5 min
    }
    reap_children();
    if (g_web_status>=0){                                             // the worker has ended: 0=refreshed 2=already-current else error
      int code=g_web_status; g_web_status=-1;
      if (code==0) web_adopt_overlay(0);
      if (g_web_manual){ g_web_manual=0; web_bcast(code==0?"done":code==2?"already-current":"error refresh-failed (see pccd log)"); }
    }
    // Sky snapshot: one S row per 60 s and one P (position) row per 10 s while NMEA is flowing (both
    // self-gate on freshness). The clock's drive is looked for every 5 s — it mounts and unmounts with the clock.
    { static double next_snap=0, next_pos=0, next_drive=0;
      if (opt_hist && t_iter > next_snap){ hist_S((double)time(NULL)); next_snap = t_iter + 60e9; }
      if (opt_hist && t_iter > next_pos){ hist_P((double)time(NULL)); next_pos = t_iter + 10e9; }
      if (t_iter > next_drive){ drive_scan(); next_drive = t_iter + 5e9; } }
    clean_when_due(); rec_look();
    upd_turn();
    if (g_cmd_rest_n) clock_rest(sfd);                    // the rest of a command that the port took in part
    // Self-heal the $PMTXTS stream: port open but nothing landing for 60 s → re-assert `pps = on`.
    // Covers a clock reboot (back to the pps=off config default), a reflash, and any app that switched
    // it off behind our back. Costs one 10-byte write a minute in the worst case (no GPS lock).
    if (sfd>=0 && t_iter - g_last_ppson > 60e9 &&
        (g_last_sample_mono==0 || t_iter - g_last_sample_mono > 60e9)) pps_assert(sfd);
    if (sfd>=0 && g_cfg_ask && g_drive[0]) cfg_ask(sfd);  // port and drive both here: what has the menu changed?
    // (re)open serial + USB interface — the clock re-enumerates on config edits and firmware flashes,
    // so treat disconnection as routine and retry quietly.
    if (sfd<0 && now_mono_ns()>next_retry){
      const char *dev = opt_dev;
      if (!dev && serial_autopick(devbuf,sizeof devbuf,&others)==0) dev=devbuf;
      if (dev && (sfd=serial_open(dev))>=0){
        if (g_nodev_warned){ fprintf(stderr,"[pccd] clock reappeared: %s\n",dev); g_nodev_warned=0; }
        g_serial_open=1; clock_port_new();
        pps_assert(sfd);                               // our feed, our switch — the clock boots with pps=off
        g_cfg_ask = 1; g_cfg_held = 0;                 // a (re)connected clock may hold menu choices config.txt lacks
        usb_close(); usb_open(serial_location(dev)); g_strays=0; g_far_n=0;   // the frame counter of this same device
#ifdef __APPLE__
        fprintf(stderr,"[pccd] serial open: %s%s\n",dev,g_usb?"":"  (no USB frame clock — arrival timestamps, ~ms accuracy)");
#else
        fprintf(stderr,"[pccd] serial open: %s  (arrival timestamps — Linux has no USB frame clock; ~ms accuracy)\n",dev);
#endif
        havePrev=0; rate.have=0; rate.ncand=0; li=0; overrun=0; pf_reset(); reg_reset(); raw_head=raw_cnt=0;   // fresh session, empty raw window
      } else {
        // Nothing to open. Say so ONCE per outage (mirrors the chrony-EACCES warn-once above): a
        // launchd pccd otherwise logs the listen banner then goes silent — same signature as a hang.
        if (!g_nodev_warned){
          g_nodev_warned = 1;
          if (opt_dev)
            fprintf(stderr,"[pccd] waiting for %s (cannot open yet) — retrying every 2s\n",opt_dev);
          else
            fprintf(stderr,"[pccd] no clock found on USB (%04x:%04x)%s — retrying every 2s\n",CLOCK_VID,CLOCK_PID,
                    others ? ", only other serial ports: name one with -d to use it" : "");
        }
        next_retry = now_mono_ns()+2e9;
      }
    }
    chrony_try_connect();

    listen6_try();
    struct pollfd pf[3+MAXCLI]; int np=0, iSer=-1, iLis, iLis6=-1, iCli;
    if (sfd>=0){ pf[np].fd=sfd; pf[np].events=POLLIN; iSer=np++; }
    pf[np].fd=g_listen; pf[np].events=POLLIN; iLis=np++;
    if (g_listen6>=0){ pf[np].fd=g_listen6; pf[np].events=POLLIN; iLis6=np++; }
    iCli=np;                                              // the clients follow the listeners
    int cmap[MAXCLI], more=0;
    for (int i=0;i<MAXCLI;i++) if (g_cli[i].fd>=0){ cmap[np-iCli]=i; pf[np].fd=g_cli[i].fd; pf[np].events = g_cli[i].more ? 0 : POLLIN; more|=g_cli[i].more; np++; }
    if (poll(pf,np,more?0:500)<0){ if (errno==EINTR) continue; break; }   // interrupted: pf still holds what the last wait found

    // client traffic
    for (int p=iCli;p<np;p++){
      Client *c=&g_cli[cmap[p-iCli]];
      if (c->more){ ws_read(c,sfd); continue; }           // first what it has sent already
      if (!(pf[p].revents & (POLLIN|POLLHUP|POLLERR))) continue;
      int r=(int)read(c->fd,c->buf+c->len,sizeof c->buf-1-c->len);
      if (r<0 && (errno==EAGAIN || errno==EWOULDBLOCK || errno==EINTR)) continue;
      if (r<=0){ cli_close(c); continue; }
      c->len+=r;
      if (c->ws) ws_read(c,sfd); else http_or_upgrade(c);
    }
    // Reap slow-loris clients: a non-WS connection that never finishes its request (no CRLFCRLF) would
    // otherwise hold its place forever. Completed requests already closed their fd; a WS upgrade set ws=1.
    // 8 s is generous for a loopback request. The 500 ms poll timeout guarantees this sweep runs even with
    // no traffic.
    { double nn=now_mono_ns(); for (int i=0;i<MAXCLI;i++) if (g_cli[i].fd>=0 && !g_cli[i].ws && nn-g_cli[i].t0>REQUEST_S*1e9) cli_close(&g_cli[i]); }
    if (pf[iLis].revents & POLLIN) accept_clients(g_listen);   // after the traffic above, whose places these may take
    if (iLis6>=0 && (pf[iLis6].revents & POLLIN)) accept_clients(g_listen6);
    // serial — POLLNVAL matters: a USB-serial node that vanishes oddly on re-enumeration (a flash /
    // replug, routine here) can leave an fd that poll() reports as INVALID rather than HUP. Without
    // POLLNVAL in the mask that fd is never drained or closed, so poll returns it ready every
    // iteration and the loop pegs a core. Treating it like any other loss closes + backs off cleanly.
    if (iSer>=0 && (pf[iSer].revents & (POLLIN|POLLHUP|POLLERR|POLLNVAL))){
      double rx_mono = now_mono_ns();                    // arrival stamp for the frame-clock fallback
      char chunk[256];
      int r=(int)read(sfd,chunk,sizeof chunk);
      if (r<=0){ fprintf(stderr,"[pccd] serial lost — will retry\n"); close(sfd); sfd=-1; g_serial_open=0; usb_close(); li=0; overrun=0; raw_head=raw_cnt=0; next_retry=now_mono_ns()+2e9; continue; }   // empty the raw window: /raw + /health go honest immediately
      did_serial=1;
      for (int i=0;i<r;i++){
        char ch=chunk[i];
        if (ch=='\n'){
          if (overrun){ overrun=0; li=0; continue; }     // this '\n' just closes a dropped over-long line
          line[li]=0; int len=li; li=0;
          if (!len) continue;
          broadcast_line(line);                          // every line goes to every PCC tab
          raw_line(line,0);                              // ...and into the full-stream record
          if (len>10 && (line[0]=='$') && strncmp(line,"$PMTXTS,",8))
            hist_feed_nmea(line,(double)time(NULL));     // GGA/GSV update the recorder's sat table
          if (len>12 && !strncmp(line,"$PMCFG,",7)) cfg_sync_line(line);   // the menu's choices, for config.txt
          if (len>8 && !strncmp(line,"$PMTXTS,",8)){
            uint64_t hf; double hmono; int gotF=(usb_frame(&hf,&hmono)==0);
            Pmtxts x;
            if (parse_pmtxts(line,&x)==0){
              g_nseen++;
              g_last_ppm = x.calerr*1e6/(32768.0*63.0); g_last_temp = x.temp; g_have_tstats = 1;
              if ((x.flags & 3) == 3) date_note((double)x.epoch);
              if ((x.flags & 3) == 3 && x.epoch>=946684800UL && x.epoch<4102444800UL)      // 2000..2099: any other is no date of a clock, and gets no day file
                hist_C(x.epoch, x.subms, x.systick, x.load, x.ext, x.dwt_pps);                 // the clock's own 1 Hz phase
              if (x.ext && havePrev){ double was=rate.f;
                if (rate_note(&rate,(double)(int32_t)(x.dwt_pps-prevDwt)))
                  fprintf(stderr,"[pccd] the clock's cycle counter now runs at %.0f per second (it was %.0f)\n",rate.f,was); }
              if (x.ext){ prevDwt=x.dwt_pps; havePrev=1; }
              if ((x.flags & 3) == 3){                   // require valid(b0)+pps(b1); rtc(b2) NOT required
                double pps_wall; const char *how; double late=0; int stray=0;   // late: ms from the pulse to its message
                // Portable SOF-regression anchor (runs on every platform when the SOF fields + a
                // DWT-rate estimate are present). NAN until it has REG_MIN history.
                double reg_mono = (x.ext && rate.have)
                  ? reg_pps_mono(x.sof_frame, x.dwt_pps, x.dwt_sof, (double)x.epoch, rx_mono, rate.f)
                  : NAN;
                if (x.ext && gotF && rate.have){
                  // IOKit hardware anchor — macOS production, and the ground truth we grade the
                  // regression against: place the named frame on the host clock, step DWT to the edge.
                  long dframe=(long)((x.sof_frame-(unsigned)(hf&0x7FF))&0x7FF);
                  if (dframe>1024) dframe-=2048;
                  double sof_mono = hmono + (double)dframe*1.0e6;             // 1 frame = 1 ms
                  double pps_mono = sof_mono + (double)(int32_t)(x.dwt_pps-x.dwt_sof)/rate.f*1e9;
                  pps_wall = wall_of_mono_ns(pps_mono); how="sof"; late=(rx_mono-pps_mono)*1e-6; stray=!pulse_on_time(pps_mono,rx_mono);
                  if (!isnan(reg_mono) && !stray){ double d=pps_mono-reg_mono; reg_dsum+=d; reg_dsq+=d*d; reg_dn++; }
                } else if (!isnan(reg_mono)){
                  // No hardware frame clock (Linux) but the regression is warm — reconstruct the edge.
                  pps_wall = wall_of_mono_ns(reg_mono); how="reg";
                } else {
                  // Cold start / no SOF fields: the sentence lands a few ms after the edge it names.
                  pps_wall = wall_of_mono_ns(rx_mono); how="arr";
                }
                double offset = (double)x.epoch - pps_wall + opt_trim;        // true - system
                g_strays = stray ? g_strays+1 : 0;
                if (g_strays==10){ usb_close(); fprintf(stderr,"[pccd] the USB frame counter does not fit this clock — using arrival times (~ms accuracy)\n"); }
                if (stray){
                  if (opt_verb) fprintf(stderr,"[pccd] pps seq=%lu REJECTED (its message came %.0f ms after it)\n",x.seq,late);
                } else if (offset>-0.5 && offset<0.5){
                  far_over();
                  if (opt_raw){ if (!opt_dry) chrony_send(pps_wall,offset); }
                  else pf_push(pps_wall,offset);
                  g_nsent++;
                  g_last_sample_mono = now_mono_ns();    // liveness stamp for /health
                  g_last_offset = offset;
                  if (opt_verb || opt_dry)
                    fprintf(stderr,"[pccd] pps seq=%lu offset=%+11.6fs [%s] (host %s chrony)%s\n",
                            x.seq, offset, how, (g_chrony>=0&&!opt_dry)?"->":"-x",
                            opt_dry?"  [dry]":"");
                } else {
                  far_note(offset);
                  if (opt_verb) fprintf(stderr,"[pccd] pps seq=%lu offset=%+.3fs [%s] REJECTED (more than 0.5 s from the system's time)\n",x.seq,offset,how);
                }
              } else if (opt_verb){
                // distinct from the sanity/range reject above: the sample failed the flags gate
                fprintf(stderr,"[pccd] pps seq=%lu flags=0x%lx REJECTED (need valid+pps; b0=%ld b1=%ld b2=%ld)\n",
                        x.seq, (unsigned long)x.flags, x.flags&1L, (x.flags>>1)&1L, (x.flags>>2)&1L);
              }
            } else if (!g_ndamaged++){
              fprintf(stderr,"[pccd] a pulse message with a wrong checksum arrived: it is not used (the count of these is given at exit)\n");
            }
          }
        } else if (overrun){
          continue;                                      // still discarding an over-long line
        } else if (li>=(int)sizeof line-1){
          // buffer full with no newline: drop this line and everything up to the next '\n' rather than
          // force-terminating and broadcasting a mid-sentence fragment (plus its tail as a second line)
          overrun=1;
          if (opt_verb) fprintf(stderr,"[pccd] serial line exceeded %d bytes — dropping to next newline\n",(int)sizeof line-1);
        } else if (ch!='\r'){ line[li++]=ch; }
      }
    }
    // Spin guard (defence in depth): if an iteration did no serial work in under 1 ms, poll() is
    // returning a persistently-ready-but-unproductive fd — an un-drainable serial node, or a
    // half-dead ws client — so sleep 5 ms to cap the loop at ~200 Hz instead of pegging a core. A
    // 500 ms poll timeout (idle) or any serial byte (live data) makes the iteration longer / sets
    // did_serial, so this never throttles real traffic or adds latency to a flowing clock.
    if (!did_serial && now_mono_ns()-t_iter < 1.0e6){ struct timespec ts={0,5*1000*1000}; nanosleep(&ts,NULL); }
  }
  fprintf(stderr,"[pccd] exiting — %ld PPS samples processed, %ld usable, %ld sent as avg%d groups, %ld outliers rejected\n",g_nseen,g_nsent,pf_groups,PF_AGG,pf_rejects);
  if (g_ndamaged) fprintf(stderr,"[pccd] %ld pulse message%s arrived with a wrong checksum, and %s not used\n",g_ndamaged,g_ndamaged==1?"":"s",g_ndamaged==1?"was":"were");
  if (reg_dn>0){ double m=reg_dsum/reg_dn, v=reg_dsq/reg_dn-m*m; if(v<0)v=0;
    fprintf(stderr,"[pccd] SOF-regression vs IOKit anchor: n=%ld  bias=%+.1fus  jitter(RMS about mean)=%.1fus\n",reg_dn,m*1e-3,sqrt(v)*1e-3); }
  worker_stop(&g_web_child); worker_stop(&g_upd_child); upd_clear(1);     // a download ends here, and leaves nothing
  drive_wait();
  if (sfd>=0) close(sfd);
  usb_close();
  if (g_chrony>=0) close(g_chrony);
  if (g_listen>=0) close(g_listen);
  if (g_listen6>=0) close(g_listen6);
  return 0;
}
