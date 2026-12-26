/* The same program runs in QEMU (a Cortex-M0) and in m0plus.mjs, and must print the same text. Part 1 runs random
   instructions with random registers and prints a sum for each kind. Part 2 is ordinary compiled code. */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
static int semihost(int op, const void *arg){ register int r0 __asm__("r0")=op; register const void *r1 __asm__("r1")=arg; __asm__ volatile("bkpt 0xab":"+r"(r0):"r"(r1):"memory"); return r0; }
static void put(const char *s){ semihost(4,s); }
static uint32_t seed=1; static uint32_t rnd(void){ seed^=seed<<13; seed^=seed>>17; seed^=seed<<5; return seed; }
static uint32_t odd(void){ uint32_t v=rnd(); switch(rnd()%8){ case 0: return 0; case 1: return 0xffffffffu; case 2: return 0x80000000u; case 3: return 0x7fffffffu; case 4: return v&0xff; case 5: return v&31; default: return v; } }
typedef struct { uint32_t r[8], psr, hi[4]; } State;
extern void run_one(State *s, uint32_t code);
__asm__(
".syntax unified\n.thumb\n.global run_one\n.thumb_func\nrun_one:\n"
" push {r4-r7,lr}\n mov r4,r8\n mov r5,r9\n mov r6,r10\n mov r7,r11\n push {r4-r7}\n"
" mov r8,r0\n push {r1}\n ldr r1,=back\n mov lr,r1\n"
" ldr r1,[r0,#36]\n mov r9,r1\n ldr r1,[r0,#40]\n mov r10,r1\n ldr r1,[r0,#44]\n mov r11,r1\n ldr r1,[r0,#48]\n mov r12,r1\n"
" ldr r1,[r0,#32]\n msr apsr_nzcvq,r1\n adds r0,#0\n msr apsr_nzcvq,r1\n"
" ldmia r0!,{r1}\n subs r0,#4\n mov r7,r8\n ldr r1,[r7,#32]\n msr apsr_nzcvq,r1\n"
" ldr r0,[r7,#0]\n ldr r1,[r7,#4]\n ldr r2,[r7,#8]\n ldr r3,[r7,#12]\n ldr r4,[r7,#16]\n ldr r5,[r7,#20]\n ldr r6,[r7,#24]\n ldr r7,[r7,#28]\n"
" pop {pc}\n"
".thumb_func\nback:\n push {r7}\n mov r7,r8\n str r0,[r7,#0]\n mrs r0,apsr\n str r0,[r7,#32]\n str r1,[r7,#4]\n str r2,[r7,#8]\n str r3,[r7,#12]\n str r4,[r7,#16]\n str r5,[r7,#20]\n str r6,[r7,#24]\n"
" pop {r0}\n str r0,[r7,#28]\n mov r0,r9\n str r0,[r7,#36]\n mov r0,r10\n str r0,[r7,#40]\n mov r0,r11\n str r0,[r7,#44]\n mov r0,r12\n str r0,[r7,#48]\n"
" pop {r4-r7}\n mov r8,r4\n mov r9,r5\n mov r10,r6\n mov r11,r7\n pop {r4-r7,pc}\n .ltorg\n");
static uint16_t code[8] __attribute__((aligned(4)));
static uint32_t field[64];
static uint32_t sum; static void mix(uint32_t v){ sum=(sum<<5|sum>>27)^v; sum*=0x9e3779b1u; }
static void kind(const char *name, int n, int (*make)(State*)){
  sum=0; uint32_t s0=seed;
  for(int k=0;k<n;k++){ State s; for(int i=0;i<8;i++) s.r[i]=odd(); for(int i=0;i<4;i++) s.hi[i]=odd(); s.psr=rnd()&0xf0000000u; for(int i=0;i<64;i++) field[i]=rnd();
    int len=make(&s); code[len]=0x4770; __asm__ volatile("dsb\n isb"); run_one(&s,(uint32_t)code|1);
    for(int i=0;i<8;i++) mix(s.r[i]); for(int i=0;i<4;i++) mix(s.hi[i]); mix(s.psr&0xf0000000u); for(int i=0;i<64;i++) mix(field[i]); }
  char b[80]; sprintf(b,"%-28s %6d from %08lx sum %08lx\n",name,n,(unsigned long)s0,(unsigned long)sum); put(b);
}
static int shifts(State*s){ (void)s; code[0]=rnd()%0x1800; return 1; }
static int addsub(State*s){ (void)s; code[0]=0x1800|(rnd()&0x7ff); return 1; }
static int imm8(State*s){ (void)s; code[0]=0x2000|(rnd()&0x1fff); return 1; }
static int data(State*s){ (void)s; code[0]=0x4000|(rnd()&0x3ff); return 1; }
static int high(State*s){ (void)s; static const uint8_t reg[]={0,1,2,3,4,5,6,7,9,10,11,12}; int d,m,o; o=rnd()%3; do { d=reg[rnd()%12]; m=reg[rnd()%12]; } while(o==1&&d<8&&m<8); code[0]=0x4400|(o<<8)|((d&8)<<4)|(m<<3)|(d&7); return 1; }
static int extend(State*s){ (void)s; static const uint16_t o[]={0xb200,0xb240,0xb280,0xb2c0,0xba00,0xba40,0xbac0}; code[0]=o[rnd()%7]|(rnd()&63); return 1; }
static int memreg(State*s){ int o=rnd()&7,m=rnd()&7,n,d=rnd()&7; do n=rnd()&7; while(n==m); static const uint8_t z[]={4,2,1,1,4,2,1,2}; uint32_t k=(rnd()%200)&~(z[o]-1); s->r[n]=(uint32_t)field; s->r[m]=k; code[0]=0x5000|(o<<9)|(m<<6)|(n<<3)|d; 
  /* the address must not reach the sum */ code[1]=0x2000|(n<<8)|1; if(o>2&&d==n) return 1; return 2; }
static int memimm(State*s){ int o=rnd()%6,n=rnd()&7,d=rnd()&7,i=rnd()&31; static const uint16_t op[]={0x6000,0x6800,0x7000,0x7800,0x8000,0x8800}; s->r[n]=(uint32_t)field; if(d==n&&!(o&1)) d=(n+1)&7; code[0]=op[o]|(i<<6)|(n<<3)|d; code[1]=0x2000|(n<<8)|1; return ((o&1)&&d==n)?1:2; }
static int multiple(State*s){ int n=rnd()&7; uint16_t l=(rnd()&0xff)&~(1<<n); if(!l) l=1<<((n+1)&7); s->r[n]=(uint32_t)field; code[0]=(rnd()&1?0xc800:0xc000)|(n<<8)|l;
  /* leave the count, not the address */ code[1]=0x466f; code[2]=0; (void)s; code[1]=0x2000|(n<<8)|2; return 2; }
static int stack(State*s){ (void)s; uint16_t a=(rnd()&0xff)|1,b; int c=__builtin_popcount(a); do b=(rnd()&0xff); while(__builtin_popcount(b)!=c); code[0]=0xb400|a; code[1]=0xbc00|b; return 2; }
static int spaddr(State*s){ (void)s; int d=rnd()&7,e=(d+1)&7,k=rnd()&63; code[0]=0xa800|(d<<8)|k; code[1]=0x466c|0; code[1]=0x4668|e; code[2]=0x1a00|(e<<6)|(d<<3)|d; code[3]=0x2000|(e<<8); return 4; }
static int cond(State*s){ (void)s; int c=rnd()%14; code[0]=0xd000|(c<<8)|0; code[1]=0x3001; code[2]=0x3102; return 3; }
static int cmp(const void*a,const void*b){ return *(const int*)a-*(const int*)b; }
static int fib(int n){ return n<2?n:fib(n-1)+fib(n-2); }
static const char *pick(int n){ switch(n){ case 0: return "zero"; case 1: return "one"; case 2: return "two"; case 3: return "three"; case 4: return "four"; case 5: return "five"; default: return "many"; } }
int main(void){
  kind("shifts by a constant",30000,shifts); kind("add, subtract",30000,addsub); kind("8-bit constant",30000,imm8); kind("data processing",60000,data); kind("high registers",30000,high); kind("extend, reverse",20000,extend);
  kind("load, store by register",30000,memreg); kind("load, store by constant",30000,memimm); kind("load, store multiple",15000,multiple); kind("push, pop",10000,stack); kind("stack address",5000,spaddr); kind("branches",10000,cond);
  char b[160]; int v[40]; for(int i=0;i<40;i++) v[i]=(int)(rnd()%2000)-1000; qsort(v,40,sizeof v[0],cmp); for(int i=0;i<40;i+=8){ sprintf(b,"%d %d %d %d ",v[i],v[i+1],v[i+2],v[i+7]); put(b);} put("\n");
  volatile double x=2.0; volatile float f=0.1f; sprintf(b,"%.12f %.9f %.6e %g\n",sqrt(x),sin(x),(double)(f*3.0f),x/7); put(b);
  volatile uint64_t q=0xfedcba9876543210ull; volatile uint32_t w=1234567; sprintf(b,"%08lx%08lx %lu %lu %ld\n",(unsigned long)((q/w)>>32),(unsigned long)(q/w),(unsigned long)(q%w),(unsigned long)(0xffffffffu/w),(long)(-1000000000/(int)w)); put(b);
  sprintf(b,"fib %d %s %s %s %ld\n",fib(17),pick(w%7),pick(3),pick(99),strtol("-0x7fffFFFF",0,0)); put(b);
  put("end\n"); static const uint32_t ex[2]={0x20026,0}; semihost(0x18,(void*)0x20026); (void)ex; for(;;){}
}
extern uint32_t _sidata,_sdata,_edata,_sbss,_ebss,_estack; void Reset(void){ uint32_t*s=&_sidata,*d=&_sdata; while(d<&_edata) *d++=*s++; for(d=&_sbss;d<&_ebss;) *d++=0; main(); for(;;){} }
static void Bad(void){ put("fault\n"); semihost(0x18,(void*)0x20023); for(;;){} }
__attribute__((section(".vec"),used)) static void (*const vec[16])(void)={(void(*)(void))&_estack,Reset,Bad,Bad};
extern char _end; void *_sbrk(int n){ static char*p; if(!p)p=&_end; char*o=p; p+=n; return o; } int _write(int a,char*b,int n){(void)a;(void)b;return n;} int _read(int a,char*b,int n){(void)a;(void)b;(void)n;return 0;} int _close(int a){(void)a;return -1;} int _lseek(int a,int b,int c){(void)a;(void)b;(void)c;return 0;} int _fstat(int a,void*b){(void)a;(void)b;return 0;} int _isatty(int a){(void)a;return 1;} void _exit(int a){(void)a;for(;;){}} int _kill(int a,int b){(void)a;(void)b;return -1;} int _getpid(void){return 1;}
