/* pretend.h: what a test cannot do to the computer it runs on. rig.py compiles it into a copy of pccd, in front of
   pccd.c. Each part is off until its variable names something.
     PRETEND_DATE   a file with a number: the date this program sees is out by so many seconds
     PRETEND_HANG   a file: while it is there, the clock's drive does not answer whoever opens it
     PRETEND_BUSY   a file: while it is there, whoever opens the clock's drive keeps a processor busy without end
     PRETEND_SLOW   how many milliseconds each fsync takes: a slow drive
     PRETEND_HOLD   a file: while it is there, no fsync comes to its end
     PRETEND_FULL   a file with a number: no file grows past so many bytes. For a file of that length the disk is full */
#include <dirent.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
static long long pretend_number(const char *name){
  const char *p=getenv(name); long long v=0; FILE *f=p?fopen(p,"r"):NULL;
  if (f){ if (fscanf(f,"%lld",&v)!=1) v=0; fclose(f); }
  return v;
}
static long long pretend_shift(void){ return pretend_number("PRETEND_DATE"); }
static time_t pretend_time(time_t *t){ time_t v=time(NULL)+(time_t)pretend_shift(); if (t) *t=v; return v; }
static int pretend_day(struct timeval *tv, void *z){ int r=gettimeofday(tv,z); tv->tv_sec+=pretend_shift(); return r; }
static void pretend_disk(void){
  long long n=pretend_number("PRETEND_FULL"); struct rlimit l; if (!getenv("PRETEND_FULL") || getrlimit(RLIMIT_FSIZE,&l)!=0) return;
  signal(SIGXFSZ,SIG_IGN); l.rlim_cur = n>0 ? (rlim_t)n : l.rlim_max; setrlimit(RLIMIT_FSIZE,&l);
}
static int pretend_clock(clockid_t c, struct timespec *ts){
  int r=clock_gettime(c,ts); pretend_disk();                   // the loop asks for the time at every turn
  if (c==CLOCK_REALTIME) ts->tv_sec+=pretend_shift();
  return r;
}
static DIR *pretend_opendir(const char *p){
  const char *h=getenv("PRETEND_HANG"), *b=getenv("PRETEND_BUSY"), *drive=getenv("PCCD_DRIVE"); int clocks = drive && !strncmp(p,drive,strlen(drive));
  while (clocks && h && access(h,F_OK)==0) usleep(20000);
  while (clocks && b && access(b,F_OK)==0) for (volatile long i=0;i<9999999;i++) {}
  return opendir(p);
}
static int pretend_fsync(int fd){
  const char *ms=getenv("PRETEND_SLOW"), *h=getenv("PRETEND_HOLD"); if (ms) usleep((useconds_t)atoi(ms)*1000);
  while (h && access(h,F_OK)==0) usleep(20000);
  return fsync(fd);
}
#define time(x) pretend_time(x)
#define gettimeofday(a,b) pretend_day(a,b)
#define clock_gettime(a,b) pretend_clock(a,b)
#define opendir(p) pretend_opendir(p)
#define fsync(fd) pretend_fsync(fd)
