/* pretend.h: what a test cannot do to the computer it runs on. rig.py compiles it into a copy of pccd, in front of
   pccd.c. Each part is off until its variable names something.
     PRETEND_DATE   a file with a number: the date this program sees is out by so many seconds
     PRETEND_HANG   a file: while it is there, the clock's drive does not answer whoever opens it
     PRETEND_SLOW   how many milliseconds each fsync takes: a slow drive */
#include <dirent.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
static long long pretend_shift(void){
  const char *p=getenv("PRETEND_DATE"); long long v=0; FILE *f=p?fopen(p,"r"):NULL;
  if (f){ if (fscanf(f,"%lld",&v)!=1) v=0; fclose(f); }
  return v;
}
static time_t pretend_time(time_t *t){ time_t v=time(NULL)+(time_t)pretend_shift(); if (t) *t=v; return v; }
static int pretend_day(struct timeval *tv, void *z){ int r=gettimeofday(tv,z); tv->tv_sec+=pretend_shift(); return r; }
static int pretend_clock(clockid_t c, struct timespec *ts){ int r=clock_gettime(c,ts); if (c==CLOCK_REALTIME) ts->tv_sec+=pretend_shift(); return r; }
static DIR *pretend_opendir(const char *p){
  const char *h=getenv("PRETEND_HANG"), *drive=getenv("PCCD_DRIVE");
  while (h && drive && !strncmp(p,drive,strlen(drive)) && access(h,F_OK)==0) usleep(20000);
  return opendir(p);
}
static int pretend_fsync(int fd){ const char *ms=getenv("PRETEND_SLOW"); if (ms) usleep((useconds_t)atoi(ms)*1000); return fsync(fd); }
#define time(x) pretend_time(x)
#define gettimeofday(a,b) pretend_day(a,b)
#define clock_gettime(a,b) pretend_clock(a,b)
#define opendir(p) pretend_opendir(p)
#define fsync(fd) pretend_fsync(fd)
