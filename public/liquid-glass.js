/*! LiquidGlass 1.0.0
 * 本物のiOS画面の録画をコマごとに測って作ったガラスの見た目と動きを、どのページからでも呼び出せるようにしたもの。
 * 使い方: const app = LiquidGlass.create('#box', { background:'grid', pages:[{ items:[{ type:'button', text:'押して', onTap(){} }] }] })
 */
(function(root,make){const api=make();if(typeof module==='object'&&module.exports)module.exports=api;else root.LiquidGlass=api})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const VS=`#version 300 es
in vec2 a;uniform vec4 uQ;uniform vec2 uS;out vec2 p;out vec2 q;
void main(){q=a;p=uQ.xy+a*uQ.zw;vec2 c=p/uS*2.-1.;gl_Position=vec4(c.x,-c.y,0,1);}`;
const HD=`#version 300 es
precision highp float;in vec2 p;in vec2 q;out vec4 o;uniform vec2 uS;
vec2 U(vec2 x){return vec2(x.x/uS.x,1.-x.y/uS.y);}
`;
const FS={
stat:HD+`uniform sampler2D t;uniform vec2 c;void main(){float m=0.,q=0.;for(int j=0;j<5;j++)for(int i=0;i<5;i++){float l=dot(texture(t,U(p+(vec2(i,j)-2.)*c*.2)).rgb,vec3(.3,.59,.11));m+=l;q+=l*l;}m/=25.;o=vec4(m,sqrt(max(q/25.-m*m,0.)),0,1);}`,
copy:HD+`uniform sampler2D t;uniform float dim;void main(){o=vec4(texture(t,U(p)).rgb*(1.-dim),1);}`,
/* スクロール端: 上はなめらか、下はくっきり境目 */
edge:HD+`uniform sampler2D t,b;uniform vec3 e;uniform float dk;
/* 実測: 端の帯 = 軽いぼかしに、広い範囲の平均色を約半分 */
vec3 wide(sampler2D b,vec2 v){vec3 q=vec3(0);for(int i=0;i<12;i++){float a=float(i)*.5236;q+=texture(b,U(v+vec2(cos(a),sin(a))*(i%3==0?22.:i%3==1?44.:66.))).rgb;}return q/12.;}
void main(){
 vec3 s=texture(t,U(p)).rgb,l=texture(b,U(p)).rgb;
 float k=max(1.-clamp((p.y-e.x+50.)/50.,0.,1.)*(.55+.45*clamp((p.y-e.x+50.)/50.,0.,1.)),step(e.y,p.y)*e.z*mix(.9,1.,smoothstep(e.y,e.y+26.,p.y)));if(k>0.)l=mix(l,wide(b,p),.46);
 l=mix(l,vec3(dk>.5?0.:1.),.06);o=vec4(mix(s,l,k),1);}`,
down:HD+`uniform sampler2D t;uniform vec2 h;void main(){vec2 u=vec2(q.x,1.-q.y);
 vec3 c=texture(t,u).rgb*4.;c+=texture(t,u-h).rgb+texture(t,u+h).rgb+texture(t,u+vec2(h.x,-h.y)).rgb+texture(t,u-vec2(h.x,-h.y)).rgb;o=vec4(c/8.,1);}`,
up:HD+`uniform sampler2D t;uniform vec2 h;void main(){vec2 u=vec2(q.x,1.-q.y);
 vec3 c=texture(t,u+vec2(-h.x*2.,0)).rgb+texture(t,u+vec2(h.x*2.,0)).rgb+texture(t,u+vec2(0,h.y*2.)).rgb+texture(t,u-vec2(0,h.y*2.)).rgb;
 c+=2.*(texture(t,u+h).rgb+texture(t,u-h).rgb+texture(t,u+vec2(h.x,-h.y)).rgb+texture(t,u-vec2(h.x,-h.y)).rgb);o=vec4(c/12.,1);}`,
bg:HD+`uniform float m,sc,dp,as;uniform sampler2D t;
 float ln(float x,float s,float w){float d=abs(mod(x+s*.5,s)-s*.5);return clamp((w*.5-d)*dp+.5,0.,1.);}
 float hs(float n){return fract(sin(n*127.1)*43758.5);}
 void main(){vec2 v=vec2(p.x,p.y+sc);vec3 c=vec3(1);
 if(m<.5){c=vec3(1.);float g=max(ln(v.x,4.,.5),ln(v.y,4.,.5));c=mix(c,vec3(0),g);
  c=mix(c,vec3(.85,.02,.02),ln(v.y,16.,1.));c=mix(c,vec3(0.,.25,.96),ln(v.x,16.,1.));
  vec2 d=abs(mod(v+32.,64.)-32.);c=mix(c,vec3(0),clamp((.48-min(d.x,d.y))*dp+.5,0.,1.)*step(max(d.x,d.y),1.9));}
 else if(m<1.5){vec2 w=vec2(p.x,p.y+sc*.35);c=mix(vec3(1.,.80,.55),vec3(1.,.55,.45),p.y/uS.y);
  float r=length(p-vec2(uS.x*.68,uS.y*.24+sc*-.12));c=mix(c,vec3(1.,.96,.84),clamp((uS.x*.17-r)*dp+.5,0.,1.));
  for(int i=0;i<7;i++){float f=float(i);float y=uS.y*(.30+f*.125)+sin(w.x*(.011+f*.0016)+f*2.1)*(26.+f*3.)+sin(w.x*.027+f*4.)*8.-sc*(.03+f*.035);
   vec3 k=mix(vec3(.96,.36,.42),vec3(.58,.52,.84),f/6.);k=mix(k,vec3(.98,.62,.30),.35*hs(f+2.)*(1.-f/6.));
   k+=.12*exp(-max(p.y-y,0.)/14.);c=mix(c,k,clamp((p.y-y)*dp+.5,0.,1.));}}
 else if(m<2.5){c=mix(vec3(.03,.03,.09),vec3(.10,.05,.16),p.y/uS.y);vec2 w=vec2(p.x,p.y+sc*.5);
  vec2 g=floor(w/62.);for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){vec2 k=g+vec2(i,j);float n=k.x*17.+k.y*59.;
   vec2 z=(k+vec2(hs(n),hs(n+3.)))*62.;float r=8.+26.*hs(n+7.),l=length(w-z);vec3 b=.5+.5*cos(6.28*(hs(n+11.)+vec3(0,.33,.62)));
   float a=clamp((r-l)*dp*.8+.5,0.,1.);c+=b*a*(.16+.34*smoothstep(r*.6,r,l))*(.4+.8*hs(n+5.));}}
 else if(m>8.5){vec2 d=mod(v+3.2,6.4)-3.2;c=mix(vec3(1),vec3(.32),clamp((.75-length(d))*dp+.5,0.,1.));}
 else if(m>7.5){vec2 d=mod(v,120.)-60.;float l=length(d);l=l<60.?l:120.-(abs(d.x)+abs(d.y));c=mix(vec3(1),vec3(.1),ln(l,4.,.7));c=mix(c,vec3(.95,.1,.1),ln(l+8.,16.,.8));}
 else if(m>6.5){c=texture(t,v/160.).rgb;}
 else if(m>5.5){c=clamp(abs(fract(floor(v.x/4.)/12.+vec3(0,.667,.333))*6.-3.)-1.,0.,1.);c=mix(c,vec3(0),ln(v.y,8.,.9));}
 else if(m>4.5){c=mix(vec3(.97),vec3(.08),max(ln(v.x,2.,.6),ln(v.y,2.,.6))*.85);}
 else if(m>3.5){c=vec3(mod(floor(v.x/4.)+floor(v.y/4.),2.));}
 else{vec2 z=p/uS-.5;float s=uS.x/uS.y;z*=as>s?vec2(s/as,1.):vec2(1.,as/s);c=texture(t,z+.5).rgb;}
 o=vec4(c,1);}`,
rect:HD+`uniform vec4 b,c,c2;uniform float r,dp;void main(){vec2 k=abs(p-b.xy)-b.zw+r;float d=length(max(k,0.))+min(max(k.x,k.y),0.)-r;
 float a=clamp(.5-d*dp,0.,1.);vec4 z=mix(c,c2,clamp((p.y-b.y)/b.w*.5+.5,0.,1.));o=vec4(z.rgb,1)*z.a*a;}`,
spr:HD+`uniform sampler2D t;uniform vec4 uv,c;uniform float lod;void main(){float a=texture(t,uv.xy+q*uv.zw,lod).a;o=vec4(c.rgb,1)*c.a*a;}`,
/* ---- ガラス本体 ---- */
glass:HD+`uniform sampler2D t,b;uniform int n;uniform vec4 B[6],R[6];uniform float K,sq,dk,dp,ca,rf,sh,fz,rw,nr,sm,two,cres,ta,ce;uniform vec4 tB;uniform vec2 mag;
uniform float wv,lf;vec3 wide(sampler2D b,vec2 v){vec3 q=vec3(0);for(int i=0;i<12;i++){float a=float(i)*.5236;q+=texture(b,U(v+vec2(cos(a),sin(a))*(i%3==0?22.:i%3==1?44.:66.))).rgb;}return q/12.;}
uniform vec4 tint,P;uniform vec3 T;uniform vec2 Z;
float bx(vec2 v,vec4 r){float k=v.x<0.?(v.y<0.?r.x:r.w):(v.y<0.?r.y:r.z);return k;}
float one(vec2 v,vec4 b,vec4 r4){v-=b.xy;float r=min(bx(v,r4),min(b.z,b.w));vec2 k=abs(v)-b.zw+r;vec2 m=max(k,0.);
 float l=sq>2.01?pow(pow(m.x,sq)+pow(m.y,sq)+1e-5,1./sq):length(m);return l+min(max(k.x,k.y),0.)-r;}
float sd(vec2 v){float d=one(v,B[0],R[0]);for(int i=1;i<n;i++){float e=one(v,B[i],R[i]);float h=max(K-abs(d-e),0.)/K;d=min(d,e)-h*h*K*.25;}return d;}
vec3 sat(vec3 c,float s){return mix(vec3(dot(c,vec3(.3,.59,.11))),c,s);}
/* 向かい合う2枚のハイライト層。1枚ずつ別の向きから光る */
float highlight(vec2 N,vec2 dir){return pow(max(dot(N,normalize(dir)),0.),2.2);}
/* 層の順番(下から): 影 → 背景(形の距離場→屈折→ぼかし→発色→明るさ調整) → 色 → 陰影 → 暗い縁 → ハイライト2枚 → 指の光 */
void main(){float d=sd(p);float mt=P.x,wh=P.y,cl=P.z,op=P.w;
 float a=clamp(.5-d*dp,0.,1.);
 float s=sd(p-vec2(0,5));float sw=sh*mix(.055,.22,dk)*exp(-max(s,0.)/(6.+Z.x*.55))*(1.-smoothstep(22.,40.,s))*mt*clamp(d*dp+.5,0.,1.);
 if(d>1.){o=vec4(0,0,0,sw*op);return;}
 vec2 e=vec2(.6,0);vec2 g=vec2(sd(p+e.xy)-sd(p-e.xy),sd(p+e.yx)-sd(p-e.yx));vec2 N=g/max(length(g),1e-4);
 float D=max(-d,0.),z=clamp(D/Z.x,0.,1.),u=1.-z;
 /* 実機録画の方眼から逆算: ずれ量 = A*(1-sqrt(1-u^2)) (断面は円) */
 float ds=Z.y*(1.-sqrt(max(1.-u*u,0.)));vec3 w=ds*vec3(1.-.16*ca,1.,1.+.16*ca);
 w*=rf*mt*smoothstep(0.,.25,length(g));
 vec2 c0=B[0].xy;vec2 v=c0+(p-c0)/mix(vec2(1),mag,mt);
 vec3 S=vec3(texture(t,U(v-N*w.x)).r,texture(t,U(v-N*w.y)).g,texture(t,U(v-N*w.z)).b);
 if(cl>.5&&cl<1.5){vec3 q=vec3(0);for(int i=0;i<4;i++){vec2 o2=vec2(i<2?-.55:.55,(i==0||i==2)?-.55:.55);q+=texture(t,U(v-N*w.y+o2)).rgb;}S=mix(S,q*.25,.8);}
 vec3 L=vec3(texture(b,U(v-N*w.x)).r,texture(b,U(v-N*w.y)).g,texture(b,U(v-N*w.z)).b);
 if(wv>0.)L=mix(L,wide(b,v-N*w.y),wv);vec3 Lm=L;if(sm>0.){vec3 q=vec3(0);for(int i=0;i<8;i++){float a=float(i)*.785;q+=texture(t,U(v-N*w.y+vec2(cos(a),sin(a))*(i%2==0?1.5:.8))).rgb;}Lm=mix(L,q*.125,sm*.8);}vec3 rg=max(sat(Lm,mix(2.25,1.45,dk)),0.);/* 実測: 後ろの色は約1.05倍の濃さで残る */float tg=1.;rg=mix(rg,vec3(mix(tg,.10,dk)),mix(clamp(rw+ta,0.,.98),clamp(.42+ta,0.,.96),dk));
 vec3 cr=mix(S,L,cl>1.5?fz:.06);cr=mix(cr,vec3(1),mix(.17,.06,dk)*(1.-step(1.5,cl)));
 /* アラートは後ろが暗くても一定の明るさを保つ */
 if(lf>0.)rg+=lf*(1.-dk)*max(0.,.765-dot(rg,vec3(.3,.59,.11)));
 vec3 C=mix(S,mix(rg,cr,min(cl,1.)),mt);
 vec3 lum=vec3(dot(mix(L,S,cl>.5?1.:.4),vec3(.3,.59,.11)));vec4 tn=tint;if(two>.5){float q=smoothstep(-3.5,3.5,one(p,B[0],R[0])-one(p,B[1],R[1]));tn=mix(tint,tB,q);tn.rgb=mix(tint.a<.01?tB.rgb:tint.rgb,tB.rgb,q);}C=mix(C,mix(tn.rgb*(cl>.5?.62+.42*lum:.80+.28*lum),max(tn.rgb-.012-(1.-dot(wide(b,v),vec3(.3,.59,.11)))*.105,0.),smoothstep(.93,1.,tn.a)),tn.a*mt);
 /* 内側のやわらかい陰影と縁の光 */
 float nl=dot(N,vec2(-.28,-.96));float soft=exp(-D/5.)*nr,lens=step(1.5,cl);
 C+=(lf>0.?.45:1.)*mt*soft*.05*(.4+max(nl,0.))*mix(1.,.3,lens);C-=mt*soft*.05*max(-nl,0.);
 /* 縁は2段: 一番外に細い暗い線、すぐ内側に白い線(iOS 27で加わった暗い縁) */
 float edge=(1.-smoothstep(.15,.7,D))*nr,line=smoothstep(.2,.6,D)*(1.-smoothstep(.75,1.7,D))*nr;
 float hi=(lf>0.?mix(.75,.5,max(-N.y,0.)):1.)*(.10+.90*(highlight(N,vec2(-.28,-.96))+highlight(N,vec2(.28,.96))));
 C*=1.-mt*edge*mix(mix(.30,.45,lens),.12,dk)*(1.+ce)*mix(1.,.25,max(N.y,0.)*(1.-lens));/* 下の縁は暗い線がほとんど無い */
 C=mix(C,C*.7,mt*line*(1.-hi)*(cl>.5?.7:.10));
 /* 色つきは白でなく、その色を少し明るくした線 */
 float bot=mix(1.,.5,max(N.y,0.)*(1.-lens));C=mix(C,mix(vec3(1),min(tn.rgb*1.12+.09,1.),smoothstep(.2,.8,tn.a)*step(.01,tn.a)),mt*line*hi*bot*mix(cl>1.5?.45:cl>.5?.75:.92,.55,dk));
 /* 指の下から広がる光 */
 float gd=length(p-T.xy);C+=T.z*mix(.10,1.,dk)*(.20*exp(-gd*gd/2600.)+.10*exp(-gd/110.))*(cl>1.5?.35:1.);
 C*=1.-cres*.55*(1.-smoothstep(.3,2.1,D))*smoothstep(.45,.9,-N.x);
 C=mix(C,vec3(1),wh);
 float A=a*op;o=vec4(clamp(C,0.,1.)*A,A+sw*op*(1.-a));}`};

const mx=(a,b,t)=>a+(b-a)*t,cl=(x,a=0,b=1)=>Math.min(b,Math.max(a,x)),ss=(a,b,x)=>{x=cl((x-a)/(b-a));return x*x*(3-2*x)};
const hex=(h,a=1)=>{if(h.length===4)h='#'+h[1]+h[1]+h[2]+h[2]+h[3]+h[3];return[parseInt(h.slice(1,3),16)/255,parseInt(h.slice(3,5),16)/255,parseInt(h.slice(5,7),16)/255,a]};
const IC={drop:'fM12 2C12 2 5 10.4 5 15a7 7 0 0 0 14 0C19 10.4 12 2 12 2Z',list:'sM9 6H21M9 12H21M9 18H21M4 6h.01M4 12h.01M4 18h.01',tune:'sM3 7H12M18 7H21M3 17H6M12 17H21M15 4.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2ZM9 14.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 0 1 0-5.2Z',
play:'fM6 4.2C6 3 7.2 2.4 8.2 3L20 10.4c1.1.7 1.1 2.4 0 3.1L8.2 21C7.2 21.6 6 21 6 19.8Z',pause:'fM6 4h4.4v16H6ZM13.6 4H18v16h-4.4Z',note:'fM10.6 3.6q0-1.1 1.1-1.3L17.4 1.4q1-.2 1 .9V5.2q0 .9-.9 1.1L12.7 7.1V19a3.2 2.9 0 1 1-2.1-2.72Z',
heart:'sM12 20.5S3 15 3 8.8A4.7 4.7 0 0 1 12 7a4.7 4.7 0 0 1 9 1.8C21 15 12 20.5 12 20.5Z',heartf:'fM12 21S2.5 15.3 2.5 8.7A5 5 0 0 1 12 6.4a5 5 0 0 1 9.500 2.300C21.500 15.300 12 21 12 21Z',star:'sM12 3l2.700 5.800 6.300.8-4.700 4.300 1.300 6.300L12 17l-5.600 3.200 1.300-6.300L3 9.600l6.300-.8Z',starf:'fM12 2l3 6.400 7 .9-5.200 4.700 1.400 7L12 17.600 5.800 21l1.400-7L2 9.300l7-.9Z',
grid:'sM4.07 3.07h2.2a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1h-2.2a1 1 0 0 1-1-1v-2.2a1 1 0 0 1 1-1ZM10.90 3.07h2.2a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1h-2.2a1 1 0 0 1-1-1v-2.2a1 1 0 0 1 1-1ZM17.73 3.07h2.2a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1h-2.2a1 1 0 0 1-1-1v-2.2a1 1 0 0 1 1-1ZM4.07 9.90h2.2a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1h-2.2a1 1 0 0 1-1-1v-2.2a1 1 0 0 1 1-1ZM10.90 9.90h2.2a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1h-2.2a1 1 0 0 1-1-1v-2.2a1 1 0 0 1 1-1ZM17.73 9.90h2.2a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1h-2.2a1 1 0 0 1-1-1v-2.2a1 1 0 0 1 1-1ZM4.07 16.73h2.2a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1h-2.2a1 1 0 0 1-1-1v-2.2a1 1 0 0 1 1-1ZM10.90 16.73h2.2a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1h-2.2a1 1 0 0 1-1-1v-2.2a1 1 0 0 1 1-1ZM17.73 16.73h2.2a1 1 0 0 1 1 1v2.2a1 1 0 0 1-1 1h-2.2a1 1 0 0 1-1-1v-2.2a1 1 0 0 1 1-1Z',home:'fM12 2.500 1.800 11.300h2.900V21h5.300v-6h4v6h5.300v-9.700h2.900Z',search:'sM10.500 4a6.500 6.500 0 1 1 0 13 6.500 6.500 0 0 1 0-13ZM15.400 15.400 21 21',user:'fM12 3a4.500 4.500 0 1 1 0 9 4.500 4.500 0 0 1 0-9ZM3.500 21c0-4.500 4-7 8.500-7s8.500 2.500 8.500 7Z',
dots:'fM5 10.200a1.900 1.900 0 1 1 0 3.800 1.900 1.900 0 0 1 0-3.800ZM12 10.200a1.900 1.900 0 1 1 0 3.800 1.900 1.900 0 0 1 0-3.800ZM19 10.200a1.900 1.900 0 1 1 0 3.800 1.900 1.900 0 0 1 0-3.800Z',copy:'sM8 8h12v13H8ZM16 8V3H4v13h4',share:'sM12 15V3M8 6.500 12 2.500l4 4M7 10H4.500v11h15V10H17',trash:'sM4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
plus:'sM12 4v16M4 12h16',minus:'sM4 12h16',photo:'sM3 5h18v14H3ZM3 16l5-5 5 5 3-3 5 5M16.500 9h.01',spark:'fM11 2l2.200 6.800L20 11l-6.800 2.200L11 20l-2.200-6.800L2 11l6.800-2.200ZM19.500 15l1 2.700 2.700 1-2.700 1-1 2.700-1-2.700-2.700-1 2.700-1Z',check:'sM4 12.500 10 18.500 20 6'};

/* Apple公式のシステムカラー [ライト,ダーク] */
const SYS={blue:['#0088ff','#0091ff'],pink:['#ff2d55','#ff375f'],green:['#34c759','#30d158'],orange:['#ff8d28','#ff9230'],purple:['#cb30e0','#db34f2'],yellow:['#ffcc00','#ffd600'],mint:['#00c8b3','#00dac3'],indigo:['#6155f5','#6d7cff']};

const BG={grid:0,sunset:1,night:2,checker:4,lines:5,rainbow:6,text:7,rings:8,dots:9};
const err=(c,m)=>{const e=new Error('LiquidGlass: '+m);e.code=c;return e};
const call=(f,...a)=>{if(typeof f!=='function')return;try{return f(...a)}catch(e){console.error(e)}};
const FT0='-apple-system,"Hiragino Sans","Noto Sans JP","Yu Gothic",system-ui,sans-serif';

/* ================= 描画エンジン(1つのcanvasに1つ) ================= */
function engine(cv,box,M){
const O=M.opts,FT=O.font||FT0;
const gl=cv.getContext('webgl2',{alpha:false,antialias:false,powerPreference:'high-performance'});
if(!gl)throw err('NO_WEBGL2','このブラウザではWebGL2が使えません');
const calm=O.motion===false||matchMedia('(prefers-reduced-motion:reduce)').matches;
let Zm=1,qual=1,slow=0,W=375,H=800,D=2,sT=0,sB=0,manual=false,dead=false,raf=0;
function sh(t,s){const x=gl.createShader(t);gl.shaderSource(x,s);gl.compileShader(x);if(!gl.getShaderParameter(x,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(x));return x}
const PG={};
for(const k in FS){const g=gl.createProgram();gl.attachShader(g,sh(gl.VERTEX_SHADER,VS));gl.attachShader(g,sh(gl.FRAGMENT_SHADER,FS[k]));gl.bindAttribLocation(g,0,'a');gl.linkProgram(g);
 if(!gl.getProgramParameter(g,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(g));
 const u={};for(let i=0,n=gl.getProgramParameter(g,gl.ACTIVE_UNIFORMS);i<n;i++){const f=gl.getActiveUniform(g,i);u[f.name.replace('[0]','')]={l:gl.getUniformLocation(g,f.name),t:f.type}}PG[k]={g,u}}
gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([0,0,1,0,0,1,1,1]),gl.STATIC_DRAW);gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
function run(k,q,o){const P=PG[k];gl.useProgram(P.g);let n=0;const set=(a,v)=>{const u=P.u[a];if(!u)return;const l=u.l;
 if(u.t===gl.SAMPLER_2D){gl.activeTexture(gl.TEXTURE0+n);gl.bindTexture(gl.TEXTURE_2D,v);gl.uniform1i(l,n++)}
 else if(u.t===gl.FLOAT)gl.uniform1f(l,v);else if(u.t===gl.INT)gl.uniform1i(l,v);
 else if(u.t===gl.FLOAT_VEC2)gl.uniform2fv(l,v);else if(u.t===gl.FLOAT_VEC3)gl.uniform3fv(l,v);else gl.uniform4fv(l,v)};
 set('uQ',q);set('uS',[W,H]);for(const a in o)set(a,o[a]);gl.drawArrays(gl.TRIANGLE_STRIP,0,4)}

/* ---------- targets ---------- */
let F={},bl=[],LV=4;
function tex(w,h){const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA8,w,h,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
 for(const[a,b]of[[gl.TEXTURE_MIN_FILTER,gl.LINEAR],[gl.TEXTURE_MAG_FILTER,gl.LINEAR],[gl.TEXTURE_WRAP_S,gl.MIRRORED_REPEAT],[gl.TEXTURE_WRAP_T,gl.MIRRORED_REPEAT]])gl.texParameteri(gl.TEXTURE_2D,a,b);
 const f=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,f);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t,0);return{t,f,w,h}}
function free(x){gl.deleteTexture(x.t);gl.deleteFramebuffer(x.f)}
function to(x){gl.bindFramebuffer(gl.FRAMEBUFFER,x?x.f:null);gl.viewport(0,0,x?x.w:cv.width,x?x.h:cv.height)}
let boxW=0,boxH=0;const pr=document.createElement('div');pr.style.cssText='position:fixed;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)';if(O.safeArea)box.appendChild(pr);
function resize(force){const iw=box.clientWidth||320,ih=Math.max(120,box.clientHeight||O.height||640);if(!force&&iw===boxW&&ih===boxH)return;boxW=iw;boxH=ih;
 W=O.width||(iw<=520?375:iw);Zm=iw/W;H=ih/Zm;/* 本物と同じ幅375で組んで、置き場所の幅に拡大する */
 D=Math.max(1,Math.min(devicePixelRatio||1,O.maxPixelRatio||2.2)*qual)*Zm;const mp=Math.sqrt(Math.min(1,(O.maxPixels||3.2e6)/(W*D*H*D)));D*=mp;cv.width=Math.max(1,Math.round(W*D));cv.height=Math.max(1,Math.round(H*D));cv.style.width=iw+'px';cv.style.height=ih+'px';
 if(O.safeArea){const cs=getComputedStyle(pr);sT=(parseFloat(cs.paddingTop)||0)/Zm;sB=(parseFloat(cs.paddingBottom)||0)/Zm}
 for(const k in F)free(F[k]);bl.forEach(free);F={};bl=[];for(const k of'abcdef')F[k]=tex(cv.width,cv.height);
 let w=cv.width,h=cv.height;for(let i=0;i<5;i++){w=Math.max(1,w>>1);h=Math.max(1,h>>1);bl.push(tex(w,h))}
 for(const k of['x','y','z'])F['b'+k]=tex(cv.width>>1||1,cv.height>>1||1);
 atlasReset();lens.live=false;for(const k in el)el[k].live=false;dirty=3}
const full=()=>[0,0,W,H];
function blur(src,dst,ex=0){const n=Math.max(1,Math.min(5,Math.round(Math.log2(D)+1.2+set_.blur*2.6+ex-.35)));let s=src;gl.disable(gl.BLEND);
 for(let i=0;i<n;i++){to(bl[i]);run('down',full(),{t:s.t,h:[.5/bl[i].w,.5/bl[i].h]});s=bl[i]}
 for(let i=n-2;i>=0;i--){to(bl[i]);run('up',full(),{t:s.t,h:[.5/s.w,.5/s.h]});s=bl[i]}
 to(dst);run('copy',full(),{t:s.t,dim:0});gl.enable(gl.BLEND);return dst.t}

/* ---------- atlas: 文字とアイコン ---------- */
const ac=document.createElement('canvas');ac.width=ac.height=2048;let AH=2048,redo=false;const ax=ac.getContext('2d');const at=gl.createTexture();let am={},px=8,py=8,rh=0,aD=false;
function atlasReset(){am={};px=py=8;rh=0;ax.clearRect(0,0,2048,AH);aD=true}
/* 文字の置き場がいっぱいになったら、倍に広げて描き直す */
function atlasFull(){redo=true;if(AH<4096&&gl.getParameter(gl.MAX_TEXTURE_SIZE)>=4096){AH=4096;ac.height=AH}atlasReset()}
function slot(k,w,h,f){const s=Math.min(D,2010/w),pw=Math.ceil(w*s)+16,ph=Math.ceil(h*s)+16;if(px+pw>2040){px=8;py+=rh;rh=0}
 if(py+ph>AH-8){return null}
 ax.save();ax.translate(px+8,py+8);ax.scale(s,s);ax.fillStyle=ax.strokeStyle='#fff';f(ax);ax.restore();
 const r=am[k]={u:[px/2048,py/AH,pw/2048,ph/AH],w:pw/s,h:ph/s,iw:w};px+=pw;rh=Math.max(rh,ph);aD=true;return r}
function txt(s,z,wt){const k=s+'|'+z+'|'+wt;if(am[k])return am[k];ax.font=`${wt} ${z}px ${FT}`;const w=ax.measureText(s).width+2;
 return slot(k,w,z*1.4,c=>{c.font=`${wt} ${z}px ${FT}`;c.textBaseline='middle';c.fillText(s,1,z*.72)})||(atlasFull(),txt(s,z,wt))}
function ico(n,z){const k='#'+n+z;if(am[k])return am[k];const d=IC[n];if(!d)throw err('BAD_ICON','アイコンがありません: '+n+'（使えるもの: '+Object.keys(IC).join(', ')+'）');return slot(k,z,z,c=>{c.scale(z/24,z/24);const p=new Path2D(d.slice(1));if(d[0]==='f')c.fill(p);else{c.lineWidth=n==='grid'||n==='heart'||n==='star'?1.4:n==='list'||n==='tune'?1.75:2;c.lineCap=c.lineJoin='round';c.stroke(p)}})||(atlasFull(),ico(n,z))}
function pushAtlas(){gl.bindTexture(gl.TEXTURE_2D,at);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,ac);gl.generateMipmap(gl.TEXTURE_2D);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);aD=false}

const tt=gl.createTexture();{const c=document.createElement('canvas');c.width=c.height=512;const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,512,512);x.fillStyle='#111';x.font='600 25px '+FT;x.textBaseline='middle';const w=['ガラスの屈折','Liquid 0123','にじむ文字','ABC abc 456'];for(let i=0;i<16;i++)x.fillText(w[i%4],14+(i%2)*250,16+i*32,235);gl.bindTexture(gl.TEXTURE_2D,tt);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,c);gl.generateMipmap(gl.TEXTURE_2D);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR)}
/* ---------- ばね: 全部この3種類だけ ---------- */
const FAST=[700,1],STD=[402,.88],SLOW=[306,1];
const all=[];class Sp{constructor(x=0,k=320,z=.72){this.x=this.t=x;this.v=0;this.k=k;this.z=calm?1:z;all.push(this)}
 step(d){const c=2*Math.sqrt(this.k)*this.z;const n=Math.max(1,Math.ceil(d/.004)),h=d/n;for(let i=0;i<n;i++){this.v+=((this.t-this.x)*this.k-this.v*c)*h;this.x+=this.v*h}if(Math.abs(this.t-this.x)<.0008&&Math.abs(this.v)<.01){this.x=this.t;this.v=0;return false}return true}
 set(x){this.x=this.t=x;this.v=0}}
/* ゼリー: 録画の指の軌跡から逆算。加速で横に伸び、減速で縦に縮んで揺れ戻る */
const jel=[];function jelly(pos,g,k=72,z=.48){const j=new Sp(0,k,z);jel.push({pos,g:calm?0:g,j,pv:0});return j}
function jellyStep(d){for(const q of jel){const v=q.pos.v,a=(v-q.pv)/d;q.pv=v;q.j.t=cl(q.g*a*v/(Math.abs(v)+25),-.6,.6);if(Math.abs(q.j.t)<.0005)q.j.t=0}}
const SC={},SB={};
for(const k in SYS){SC[k]=hex(SYS[k][0]);SB[k]=hex(SYS[k][0])}
const BLUE=SC.blue,PINK=SC.pink,GRN=SC.green,tone=(k,a=1)=>[SC[k][0],SC[k][1],SC[k][2],a];
/* バーの上の色は実測でガラスの分だけ暗い(-18/255) */
function syncColors(d){for(const k in SYS){const a=hex(SYS[k][0]),b=hex(SYS[k][1]);for(let i=0;i<3;i++){SC[k][i]=mx(a[i],b[i],d);SB[k][i]=Math.max(0,SC[k][i]-.07*(1-d))}}}
/* 塗りの灰色: 溝=systemFill, 枠=tertiary, トグルoff=secondary */
const fill=(l,k)=>[.47,.47,.5,mx(l,k,dk.x)],ink2=(a=1)=>{const d=inkD??dk.x;return[mx(.235,.922,d),mx(.235,.922,d),mx(.263,.961,d),.6*a]};

/* ---------- 状態 ---------- */
const set_=M.settings;
/* 端末の「透明度を下げる」「コントラストを上げる」にも自動で合わせる */
const LESS=matchMedia('(prefers-reduced-transparency:reduce)'),MORE=matchMedia('(prefers-contrast:more)');let bgm=0,photo=null,phA=1,tab=0,now=0,dirty=3;
let lastId=null,forced=false,video=null;const sc=M.pages.map(()=>0),sH=M.pages.map(()=>0);let sv=0,mA=new Sp(0,...STD),mY=new Sp(0,...SLOW),mW=new Sp(0,...SLOW),mAt=0,mPend=0,mT=0,dk=new Sp(0,120,1);
/* 録画の実測: たたむ時はタブが先、曲名の板は約0.1秒遅れて降りる。開く時は同時 */
const mini={get x(){return mA.x},get t(){return mT},set t(v){if(v===mT)return;mT=v;mA.t=mW.t=v;if(v){mAt=now;mY.k=306;mY.z=1;mPend=now+.09}else{mPend=0;mY.k=402;mY.z=calm?1:.88;mY.t=0}}};
const lens={x:new Sp(0,...SLOW),y:new Sp(0,...STD),on:new Sp(0,...STD),drag:false,until:0};lens.j=jelly(lens.x,4.8e-5);
let ov=null;const el={};
const E=id=>el[id]||(el[id]={p:new Sp(0,700,.85),x:new Sp(0,...STD),y:new Sp(0,...STD),tx:0,ty:0});
/* ---------- Appleの公式ルール: ガラスは後ろを感じ取る ----------
   小さいガラスは1個ずつ明暗を切り替える / 大きいもの(メニュー・シート)は切り替えない
   影は後ろがごちゃごちゃなら濃く、無地なら薄い。後ろの明るさは25x50の縮小画を非同期で読む */
const SW=25,SHH=50,rd={sync:null,n:9,want:false,px:new Uint8Array(SW*SHH*4),ok:false};let inkD=null;
{const t=tex(SW,SHH);rd.f=t;rd.b=gl.createBuffer();gl.bindBuffer(gl.PIXEL_PACK_BUFFER,rd.b);gl.bufferData(gl.PIXEL_PACK_BUFFER,SW*SHH*4,gl.DYNAMIC_READ);gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null)}
function sense(t){if(rd.sync||++rd.n<4){rd.want=true;return}rd.n=0;rd.want=false;to(rd.f);gl.disable(gl.BLEND);run('stat',full(),{t,c:[W/SW,H/SHH]});gl.enable(gl.BLEND);gl.bindBuffer(gl.PIXEL_PACK_BUFFER,rd.b);gl.readPixels(0,0,SW,SHH,gl.RGBA,gl.UNSIGNED_BYTE,0);gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null);rd.sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);gl.flush()}
function sensed(){if(!rd.sync)return false;const q=gl.clientWaitSync(rd.sync,0,0);if(q===gl.TIMEOUT_EXPIRED)return true;gl.deleteSync(rd.sync);rd.sync=null;if(q===gl.WAIT_FAILED)return false;gl.bindBuffer(gl.PIXEL_PACK_BUFFER,rd.b);gl.getBufferSubData(gl.PIXEL_PACK_BUFFER,0,rd.px);gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null);const f=!rd.ok;rd.ok=true;if(f)dirty=2;rd.fresh=true;return false}
function behind(x,y,w,h){let l=0,b=0,n=0;const x0=cl(Math.floor(x/W*SW),0,SW-1),x1=cl(Math.floor((x+w)/W*SW),0,SW-1),y0=cl(Math.floor(y/H*SHH),0,SHH-1),y1=cl(Math.floor((y+h)/H*SHH),0,SHH-1);for(let j=y0;j<=y1;j++)for(let i=x0;i<=x1;i++){const k=((SHH-1-j)*SW+i)*4;l+=rd.px[k];b+=rd.px[k+1];n++}return[l/n/255,b/n/255]}
function adapt(e,cx,cy,w,h){if(!e.dk){e.dk=new Sp(dk.t,...SLOW);e.bz=.3;e.nw=true}if(rd.ok&&cy>-h&&cy<H+h){const[l,b]=behind(cx-w/2,cy-h/2,w,h),t=forced?dk.t:l<.30?1:l>.40?0:e.dk.t;e.dk.t=t;if(e.nw){e.nw=false;e.dk.set(t);e.bz=b}else e.bz+=(b-e.bz)*.12}return{dkv:e.dk.x,sh:.22+.4*cl(e.bz*3.2)}}
let L,hits;const ink=(a=1)=>{const d=inkD??dk.x;return[d,d,d,a]};

/* ---------- 部品 ---------- */
const rect=(l,x,y,w,h,r,c,c2)=>L[l].push(['r',x,y,w,h,r,c,c2||c]);
function spr(l,s,cx,cy,c,k=1,lod=0){L[l].push(['s',s,cx,cy,c,k,lod])}
function text(l,s,x,y,z,wt,c,al='c',k=1,lod=0){const t=txt(s,z,wt);spr(l,t,al==='l'?x+t.iw/2*k:x,y,c||ink(),k,lod)}
function digits(l,s,x,y,z,wt,c){for(let i=s.length-1;i>=0;i--){const t=txt(s[i],z,wt),w=t.iw-2;x-=w;spr(l,t,x+w/2,y,c)}}
const icon=(l,n,x,y,z,c,k=1,lod=0)=>spr(l,ico(n,z),x,y,c||ink(),k,lod);
/* shapes:[cx,cy,hw,hh,r|[4]] */
function glass(l,shapes,o={}){const m=Math.min(...shapes.slice(0,1).map(s=>Math.min(s[2],s[3])));const G=['g',shapes,Object.assign({rw:.52,k:18,sq:2,mag:[1,1],tint:[0,0,0,0],mat:1,white:0,clear:0,op:1,T:[0,0,0],sh:1},o)];const O=G[2],h=m*2;/* 実測: 高さ34/37/99ptの3点 */if(O.clear>1.5){O.bz=h*.176;O.th=O.bz*1.7}else{O.bz=Math.min(h*.345,18.75);O.th=O.bz*cl(1.9+(h-34)*.02,1.9,3.2)}O.sh*=.7+cl(h/170)*.5;if(l==='g1'&&O.sm==null&&O.clear<.5&&O.tint[3]<.1){const q=1-ss(44,72,h);O.sm=mx(.17,1,q);O.rw+=.09*q-.03*(1-q)}L[l].push(G)}
const hit=(x,y,w,h,o)=>hits.push(Object.assign({x,y,w,h},o));
/* 押すとふくらみ、光り、指に引っぱられるガラス */
/* 実測: 大きさに関係なく一番長い辺が約17pt増える。指を遠くへ動かしても1〜3ptしかついてこない */
function shape(id,cx,cy,w,h,r,o={}){const e=E(id),rb=v=>4*Math.tanh(v/200),ox=rb(e.x.x),oy=rb(e.y.x),p=e.p.x,sk=1+p*17/Math.max(w,h);
 return{s:[cx+ox,cy+oy,w*sk/2,h*sk/2,typeof r==='number'?r*sk:r.map(v=>v*sk)],x:cx+ox,y:cy+oy,k:sk,T:[e.tx,e.ty,p]}}
let fadeK=0;/* 上に何か出ている間、後ろの文字は薄く、色は灰色に */
function btn(l,id,cx,cy,w,h,o,label,tap){const r=o.r??h/2;if(fadeK>.01&&l==='g1'){if(o.tint&&o.tint[3]>.1){const t=o.tint;o=Object.assign({},o,{tint:[mx(t[0],.72,fadeK),mx(t[1],.70,fadeK),mx(t[2],.74,fadeK),mx(t[3],.5,fadeK)]})}const lb=label;label=(...a)=>{const n0=L.l1.length;lb(...a);for(const z of L.l1.slice(n0))if(z[0]==='s')z[4]=[z[4][0],z[4][1],z[4][2],z[4][3]*(1-.7*fadeK)]}}
 if(o.dead){const A=adapt(E('_'+id),cx,cy,w,h);glass(l,[[cx,cy,w/2,h/2,r]],Object.assign({},A,o));inkD=A.dkv;label(cx,cy,1);inkD=null;hit(cx-w/2,cy-h/2,w,h,{id:'_'+id});return}
 if(ov&&ov.kind==='menu'&&ov.id===id){ov.lb=label;ov.bA=adapt(E(id),cx,cy,w,h);ov.pg=l==='g1'||o.sm>.5;if(ov.out)hit(cx-w/2,cy-h/2,w,h,{id,tap,bar:l!=='g1'});return}
 const q=shape(id,cx,cy,w,h,r,o),e=E(id),A=o.clear?{}:adapt(e,cx,cy,w,h);glass(l,[q.s],Object.assign({T:q.T},A,o));inkD=A.dkv??null;const D0=e.dm?e.dm.x:0;if(D0>.01){const K=['l0','l1','l2'],n0=K.map(k=>L[k].length);label(q.x,q.y,q.k);K.forEach((k,i)=>{for(const z of L[k].slice(n0[i]))if(z[0]==='s')z[4]=[z[4][0],z[4][1],z[4][2],z[4][3]*(1-.55*D0)]})}else label(q.x,q.y,q.k);inkD=null;
 hit(cx-w/2,cy-h/2,w,h,{id,grab:o.grab,tap,bar:l!==0&&l!=='g1'})}
/* 実測: つまみは両端から17pt内側まで。指を1動かすと値は「指の移動÷線の長さ」だけ進む(つまみは約0.89) */
function slider(id,x,y,w,v,fn,steps){const e=E(id),I=17,R=w-2*I,tx=x+I+v*R,bx=e.live&&e.tx2?cl(e.tx2.x,x+I,x+w-I):tx;
 rect('base',x,y-3,w,6,3,fill(.2,.36));if(steps)for(let i=0;i<=steps;i++)rect('base',x+I+i/steps*R-2,y+9,4,4,2,ink(.55));
 rect('base',x,y-3,bx-x,6,3,BLUE);lensThumb('g1','slider',e,tx,y,38,24,true);
 hit(x-10,y-24,w+20,48,{id,free:true,pred:true,down(px){if(Math.abs(px-tx)>34)fn(cl((px-x-I)/R));e.g0=px;e.v0=Math.abs(px-tx)>34?cl((px-x-I)/R):v},move(px){let n=cl(e.v0+(px-e.g0)/w);if(steps)n=Math.round(n*steps)/steps;fn(n)}})}
/* つまみなし: 触ると棒そのものが太くなる */
function bar1(id,x,y,w,v,fn){const e=E(id),h=6+e.p.x*8;rect('base',x,y-h/2,w,h,h/2,fill(.2,.36));rect('base',x,y-h/2,Math.max(h,v*w),h,h/2,BLUE);
 hit(x-10,y-24,w+20,48,{id,free:true,down(px){e.g0=px;e.v0=v},move(px){fn(cl(e.v0+(px-e.g0)/w))}})}
/* 白いつまみ ⇄ 透明レンズ */
/* スライダー・トグル・セグメントは同じ部品: 普段は白い板、触ると持ち上がってレンズになる。
   gw,gh=持ち上がった時の広がり / follow=指につく時のばね / rest=戻る時のばね / jelly=伸び縮み(効き,硬さ,揺れ) / 全部録画の実測 */
const LENS={slider:{gw:9.9,gh:6.6,follow:[15000,.6],rest:[15000,.6],jelly:[2.28e-5,70,.34],he:1.04,mag:[1,1],ca:0},
 toggle:{gw:10.5,gh:7,follow:[194,.84],rest:[900,.9],jelly:[1.8e-5,72,.48],he:1.14,mag:[.85,.775],ca:0,cres:1},
 seg:{gw:11.5,gh:7,follow:[137,.65],rest:[137,.65],jelly:[4.8e-5,72,.48],he:1.14,mag:[.96,.83],ca:1.6}};
function lensThumb(l,kind,e,x,y,w,h,held){const K=LENS[kind];if(!e.tx2){e.tx2=new Sp(x,...K.rest);e.j=jelly(e.tx2,...K.jelly)}
 const f=held?K.follow:K.rest;e.tx2.k=f[0];e.tx2.z=calm?1:f[1];e.p.k=e.p.t?2500:520;e.p.z=1;e.tx2.t=x;if(!e.live){e.tx2.set(x);e.live=true}
 const p=e.p.x,q=cl(p),J=e.j.x*q,s=1+p*.55;
 glass(l,[[e.tx2.x,y,(w/2+p*K.gw)*Math.exp(J),(h/2+p*K.gh)*Math.exp(-K.he*J),40]],{white:cl(1-p*1.8),clear:2,mag:[mx(1,K.mag[0],q),mx(1,K.mag[1],q)],ca:K.ca,cres:(K.cres||0)*q,fz:1-ss(.45,.95,p),bz:h*s*.30,th:h*s*.42,sh:.7});return L[l][L[l].length-1][2]}

function head0(n,x,y,d){text('base',n,x,y,20,700,ink(),'l');if(d){const t=txt(d,13,500);rect('base',x-2,y+16,t.iw+8,20,6,!inCard&&(bgm===0||bgm>3)?[1,1,1,.8]:[0,0,0,0]);text('base',d,x,y+26,13,500,ink(.75),'l')}}
function thumbSeg(e,x,y,w,h,t){const g=lensThumb('g1','seg',e,x,y,w,h,true),p=e.p.x;g.white=cl(1-p*1.8)*mx(1,.32,dk.x);g.mat=mx(cl(p*2),1,.2);
 text('l1',t,e.tx2.x,y,14,700,ink(cl(1-p*1.6)))}
/* ================= 画面: 渡された部品を上から順に並べる ================= */
const cid=it=>'u:'+it._id;
/* 色: 'blue'などのApple公式名 / '#rrggbb' / [r,g,b](0〜1) */
function color(c,a){if(Array.isArray(c))return[c[0],c[1],c[2],a??c[3]??1];if(SC[c])return tone(c,a??1);if(typeof c==='string'&&/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c))return hex(c,a??1);throw err('BAD_COLOR','色がわかりません: '+c+'（使える名前: '+Object.keys(SYS).join(', ')+' / #rrggbb）')}
const wc=new Map();
function wrap(s,z,wt,w){s=String(s??'');const k=z+'|'+wt+'|'+Math.round(w)+'|'+s;let r=wc.get(k);if(r)return r;ax.save();ax.setTransform(1,0,0,1,0,0);ax.font=`${wt} ${z}px ${FT}`;r=[];
 for(const p of s.split('\n')){let l='';for(const t of p.match(/[A-Za-z0-9'’\-_./:#@%&+]+[ ]?|[\s\S]/gu)||['']){if(l&&ax.measureText(l+t.trimEnd()).width>w&&!/^[、。，．！？」』）,.!?)]$/.test(t)){r.push(l.trimEnd());l=''}
  if(ax.measureText(t).width>w){for(const c of t){if(l&&ax.measureText(l+c).width>w){r.push(l);l=''}l+=c}}else l+=t}r.push(l.trimEnd())}
 ax.restore();if(wc.size>800)wc.clear();wc.set(k,r);return r}
const lineH=z=>Math.round(z*1.45);
function para(l,s,x,y,w,z,wt,c,al='l',k=1){const a=wrap(s,z,wt,w),h=lineH(z);a.forEach((t,i)=>t&&text(l,t,al==='l'?x:al==='r'?x+w-txt(t,z,wt).iw/2:x+w/2,y+h*(i+.5),z,wt,c,al==='l'?'l':'c',k));return a.length*h}
const btnSize=it=>{const h=it.height||44,z=it.size||15,ls=it.text?String(it.text).split('\n'):[],tw=ls.length?Math.max(...ls.map(t=>txt(t,z,600).iw)):0,ic=it.icon?(ls.length?z+13:0):0;return{h,z,ls,tw,ic,w:typeof it.width==='number'?it.width:ls.length?Math.max(h,tw+ic+(h<40?27:44)):h}};
const matl=it=>{const st=it.style||(it.color?'tint':'glass'),clear=st==='clear';if(!['glass','clear','prominent','tint'].includes(st))throw err('BAD_STYLE','styleは glass / clear / prominent / tint のどれか: '+st);const o=clear?{clear:1}:{};if(st==='prominent'||it.color)o.tint=color(it.color||'blue',it.opacity??(clear?.9:1));return o};
const KIND={
 title:{h:(it,w)=>wrap(it.text,it.size||34,800,w).length*Math.round((it.size||34)*1.25),draw(it,x,y,w,h){const z=it.size||34,A=adapt(E(cid(it)),x+w*.35,y+h/2,w*.7,h);inkD=A.dkv;wrap(it.text,z,800,w).forEach((t,i)=>text('base',t,x,y+z*1.25*(i+.5),z,800,it.color?color(it.color):ink(),'l'));inkD=null}},
 heading:{h:it=>it.detail?46:26,draw(it,x,y,w){const A=adapt(E(cid(it)),x+w*.35,y+(it.detail?23:13),w*.7,it.detail?40:22);inkD=A.dkv;head0(it.text,x,y+13,it.detail);inkD=null}},
 text:{h:(it,w)=>wrap(it.text,it.size||15,it.weight||500,w).length*lineH(it.size||15),draw(it,x,y,w,h){const A=adapt(E(cid(it)),x+w/2,y+h/2,w,h);inkD=A.dkv;para('base',it.text,x,y,w,it.size||15,it.weight||500,it.color?color(it.color):it.secondary?ink2():ink(),(it.align||'left')[0]);inkD=null}},
 space:{h:it=>it.height??20,draw(){}},
 button:{h:it=>it.height||44,draw(it,x,y,w,h){const b=btnSize(it),bw=Math.min(w,it.width==='fill'||it._fill&&it.width==null?w:b.w),al=it.align||'center',cx=al==='left'?x+bw/2:al==='right'?x+w-bw/2:x+w/2,id=cid(it),e=E(id),o=matl(it),solid=o.tint&&!o.clear&&o.tint[3]>.5;
  if(it.radius!=null)o.r=it.radius;if(it.continuous)o.sq=2.6;if(it.disabled)o.dead=true;e.hold=!!it.menu&&!it.disabled;e.rc=[cx,y+h/2,bw,h];
  btn('g1',id,cx,y+h/2,bw,h,o,(a,c,k)=>{const f=it.disabled?.38:1,I=it.textColor?color(it.textColor,f):solid?[1,1,1,f]:ink(f),lh=20*b.z/15*k,x0=a+(b.ls.length?-(b.tw+b.ic)/2*k:0);if(it.icon)icon('l1',it.icon,b.ls.length?x0+(b.z+3)/2*k:a,c,b.ls.length?b.z+3:it.iconSize||22,I,k);b.ls.forEach((t,i)=>text('l1',t,a+b.ic/2*k,c+(i-(b.ls.length-1)/2)*lh,b.z,600,I,'c',k))},
  ()=>{if(it.menu)menu({...(Array.isArray(it.menu)?{items:it.menu}:it.menu),from:id});call(it.onTap,it)})}},
 glass:{h:it=>it.height||72,draw(it,x,y,w,h){const ge=E(cid(it)),s=ge.s||(ge.s=new Sp(it.visible===false?0:1,...SLOW)),cx=x+w/2,bw=Math.min(w,it.width||w);s.t=it.visible===false?0:1;const v=s.x,o=matl(it),A=o.clear?{}:adapt(E(cid(it)),cx,y+h/2,bw,h);if(v<=.01)return;glass('g1',[[cx,y+h/2,bw/2,h/2,Math.min(it.radius??36,h/2)]],Object.assign({mat:cl(v),op:cl(v*1.25)},A,o));inkD=A.dkv??null;
  const ls=wrap(it.text||'',16,600,bw-40);ls.forEach((t,i)=>t&&text('l1',t,cx,y+h/2+(i-(ls.length-1)/2)*22,16,600,o.tint&&!o.clear?[1,1,1,cl(v)]:ink(cl(v)),'c',1,(1-cl(v))*2.5));inkD=null}},
 slider:{h:it=>it.label?66:44,draw(it,x,y,w,h){const lo=it.min??0,hi=it.max??1,st=it.step||0,v=cl(((it.value??lo)-lo)/(hi-lo||1)),id=cid(it),cy=y+h-22,steps=st?Math.round((hi-lo)/st):0;
  if(it.label){const A=adapt(E(id+'l'),x+w/2,y+11,w,20);inkD=A.dkv;text('base',it.label,x,y+11,15,600,ink(),'l');const t=String(it.format?call(it.format,it.value??lo)??'':st?+(it.value??lo).toFixed(6):Math.round(v*100)+'%');digits('base',t,x+w,y+11,15,600,ink(.7));inkD=null}
  const fn=q=>{let n=lo+q*(hi-lo);if(st)n=+(lo+Math.round((n-lo)/st)*st).toFixed(9);n=cl(n,Math.min(lo,hi),Math.max(lo,hi));if(n!==it.value){it.value=n;call(it.onChange,n,it)}};
  if(it.thumb===false)bar1(id,x,cy,w,v,fn);else slider(id,x,cy,w,v,fn,steps&&it.ticks?steps:0)}},
 toggle:{h:()=>44,draw(it,x,y,w){const id=cid(it),e=E(id),cy=y+22,x0=it.label?x+w-63:x,hiX=x0+42,loX=x0+21,mid=x0+31.5;if(it.label){const A=adapt(E(id+'l'),x+w*.35,cy,w*.7,22);inkD=A.dkv;text('base',it.label,x,cy,16,600,ink(),'l');inkD=null}
  if(!e.c)e.c=new Sp(it.value?1:0,200,1);e.c.t=it.value?1:0;const q=e.c.x,G=it.color?color(it.color):GRN,put=v=>{if(v!==!!it.value){it.value=v;call(it.onChange,v,it)}};
  rect('base',x0,cy-14,63,28,14,[mx(.47,G[0],q),mx(.47,G[1],q),mx(.5,G[2],q),mx(mx(.16,.32,dk.x),1,q)]);lensThumb('g1','toggle',e,e.dr!=null?e.dr+x0:it.value?hiX:loX,cy,38,24,e.dr!=null);
  hit(x0-8,cy-24,84,48,{id,free:true,nomove:true,hold:.15,down(px){e.d0=px;e.mv=false;e.r0=it.value?42:21},move(px){/* 実測: 端を越えると最大10.5pt外へ引っぱられる */const v=e.r0+px-e.d0,f=u=>10.55*(1-Math.exp(-u/26));e.dr=v>42?42+f(v-42):v<21?21-f(21-v):v;if(Math.abs(px-e.d0)>8){e.mv=true;put(v>mid-x0)}},up(px,py,cancel){e.dr=null;if(!e.mv&&!cancel)put(!it.value)}})}},
 segmented:{h:()=>44,draw(it,x,y,w){const N=it.items||[],n=N.length;if(!n)return;const cy=y+22,cw=w/n,id=cid(it),e=E(id),c0=x+cw/2,v=cl(it.value|0,0,n-1),put=i=>{if(i!==it.value){it.value=i;call(it.onChange,i,it)}};
  rect('base',x,cy-18,w,36,18,fill(.12,.24));N.forEach((t,i)=>text('base',t,x+cw*(i+.5),cy,14,600,ink()));thumbSeg(e,e.dr!=null?e.dr:c0+v*cw,cy,cw-6,30,N[v]);
  hit(x,cy-22,w,44,{id,free:true,hold:.1,down(px){const i=cl(Math.floor((px-x)/cw),0,n-1);e.g0=px-(c0+i*cw);e.dr=c0+i*cw;put(i)},move(px){e.dr=rub(px-e.g0,c0,c0+(n-1)*cw);put(cl(Math.round((e.dr-c0)/cw),0,n-1))},up(){e.dr=null}})}},
 stepper:{h:()=>44,draw(it,x,y,w){const id=cid(it),cy=y+22,x0=x+w-116,st=it.step||1,v=it.value??0,put=n=>{n=cl(+n.toFixed(9),it.min??-Infinity,it.max??Infinity);if(n!==it.value){it.value=n;call(it.onChange,n,it)}};const A=adapt(E(id+'l'),x+w*.35,cy,w*.6,22);inkD=A.dkv;if(it.label)text('base',it.label,x,cy,16,600,ink(),'l');digits('base',String(v),x0-14,cy,20,700,ink());
  const B=adapt(E(id),x0+58,cy,116,38);glass('g1',[[x0+58,cy,58,19,19]],B);inkD=B.dkv;const lo=v<=(it.min??-Infinity),hi=v>=(it.max??Infinity),e=E(id);icon('l1','minus',x0+29,cy,18,ink(lo?.3:1));icon('l1','plus',x0+87,cy,18,ink(hi?.3:1));rect('l1',x0+57.5,cy-9,1,18,.5,ink(.2));inkD=null;
  hit(x0,cy-22,58,44,{id:id+'-',tap(){put(v-st)}});hit(x0+58,cy-22,58,44,{id:id+'+',tap(){put(v+st)}})}},
 group:{h:it=>(it.draggable?104:0)+(it.size||60),draw(it,x,y,w,h){const N=it.items||[],n=N.length,z=it.size||60;if(!n)return;const cy=y+h/2,c=x+w/2,want=it.spacing??(n>1?Math.min((w-z)/(n-1),z+30):0),id=cid(it);const ge=E(id);if(!ge.g){ge.g=new Sp(want,...STD);ge.m=[]}ge.g.t=want;const sh=[];let T=[0,0,0];const A=adapt(E(id),c,cy,w,z);inkD=A.dkv;
  N.forEach((q,i)=>{if(typeof q==='string')q=N[i]={icon:q};const mo=ge.m[i]||(ge.m[i]=[new Sp(0,...STD),new Sp(0,...STD)]);const bx=c+(i-(n-1)/2)*ge.g.x,px0=bx+mo[0].x,py0=cy+mo[1].x,s=shape(id+'/'+i,px0,py0,z,z,z/2);sh.push(s.s);if(s.T[2]>T[2])T=s.T;
   const o={id:id+'/'+i};if(it.draggable)Object.assign(o,{free:true,glow:true,down(px,py){mo.g=[px-mo[0].x,py-mo[1].x];0},move(px,py){mo[0].set(cl(px-mo.g[0],x+z/2-bx,x+w-z/2-bx));mo[1].set(cl(py-mo.g[1],-52,52))},tap(){call(q.onTap,q,i)}});else o.tap=()=>call(q.onTap,q,i);hit(px0-z/2,py0-z/2,z,z,o);
   if(q.icon)icon('l1',q.icon,s.x,s.y,z*.37,q.color?color(q.color):ink(),s.k);else if(q.text)text('l1',q.text,s.x,s.y,15,600,ink(),'c',s.k)});inkD=null;
  for(let i=0;i<sh.length;i+=6)glass('g1',sh.slice(i,i+6),Object.assign({k:30,T,bz:z*.317,th:z*.467},A))}},
 row:{h:(it,w)=>{const N=(it.items||[]).filter(z=>!z.hidden),g=it.spacing??12,cw=(w-g*(N.length-1))/N.length;return N.length?Math.max(...N.map(z=>kind(z).h(z,cw))):0},draw(it,x,y,w,h){const N=(it.items||[]).filter(z=>!z.hidden),g=it.spacing??12,cw=(w-g*(N.length-1))/N.length;N.forEach((z,i)=>{const hh=kind(z).h(z,cw);if(z.type==='button')z._fill=true;kind(z).draw(z,x+i*(cw+g),y+(h-hh)/2,cw,hh)})}},
 card:{h:(it,w)=>measure(it.items,w-36)+36,draw(it,x,y,w,h){const r=Math.min(it.radius??26,h/2);L.g0.push(['g',[[x+w/2,y+h/2,w/2,h/2,r]],{k:18,sq:2.5,mag:[1,1],tint:[0,0,0,0],mat:1,white:0,clear:0,op:1,T:[0,0,0],bz:18,th:22,sh:1}]);const b=L.base;L.base=L.l0;const n0=inCard;inCard=true;try{flow(it.items,x+18,y+18,w-36)}finally{L.base=b;inCard=n0}}},
 panel:{h:(it,w)=>it.height??measure(it.items,w-32)+32,draw(it,x,y,w,h){const c=it.colors||[it.color||'indigo'];rect('base',x,y,w,h,Math.min(it.radius??28,h/2),color(c[0]),color(c[c.length-1]));if(it.items)flow(it.items,x+16,y+16,w-32)}},
 list:{h:it=>(it.items||[]).length*52,draw(it,x,y,w,h){const N=it.items||[],d=dk.x,id=cid(it);rect('base',x,y,w,h,26,[mx(1,.13,d),mx(1,.13,d),mx(1,.16,d),1]);const a=Math.max(0,Math.floor((-40-y)/52)),b=Math.min(N.length,Math.ceil((H+40-y)/52));
  for(let i=a;i<b;i++){let q=N[i];if(typeof q==='string')q=N[i]={text:q};const yy=y+i*52+26,k=id+'/'+i,e=el[k];if(e&&e.p.x>.01)rect('base',x+6,yy-23,w-12,46,20,ink(.10*e.p.x));let tx=x+18;if(q.icon||q.color){rect('base',tx,yy-14,28,28,14,color(q.color||'blue'));if(q.icon)icon('base',q.icon,tx+14,yy,17,[1,1,1,1]);tx+=44}
   const dt=q.detail?txt(String(q.detail),15,500):null;text('base',clip(q.text,17,500,x+w-18-tx-(dt?dt.iw+10:0)),tx,yy,17,500,ink(),'l');if(dt)text('base',String(q.detail),x+w-18-dt.iw/2,yy,15,500,ink2());if(i<N.length-1)rect('base',tx,yy+25.5,x+w-18-tx,1,.5,ink(.14));if(q.onTap||it.onTap)hit(x,yy-26,w,52,{id:k,plain:true,tap(){call(q.onTap,q,i);call(it.onTap,q,i)}})}}},
 custom:{h:it=>it.height||100,draw(it,x,y,w,h){call(it.draw,painter(it,x,y),{width:w,height:h,time:now,dark:dk.x>.5})}}
};
let inCard=false;
const kind=it=>KIND[it.type]||(()=>{throw err('BAD_TYPE','部品の種類がわかりません: '+it.type+'（使えるもの: '+Object.keys(KIND).join(', ')+'）')})();
const clip=(s,z,wt,w)=>{s=String(s??'');if(txt(s,z,wt).iw<=w)return s;const k='…'+z+wt+Math.round(w)+s;let r=wc.get(k);if(r)return r;ax.save();ax.setTransform(1,0,0,1,0,0);ax.font=`${wt} ${z}px ${FT}`;let a=[...s];while(a.length>1&&ax.measureText(a.join('')+'…').width>w)a.pop();ax.restore();r=a.join('').trimEnd()+'…';wc.set(k,r);return r};
const measure=(a,w)=>{let y=0,g=0;for(const it of a||[])if(!it.hidden){y+=g+kind(it).h(it,w);g=it.gap??14}return y};
function flow(a,x,y,w){let g=0;for(const it of a||[]){if(it.hidden)continue;y+=g;const K=kind(it),h=K.h(it,w);if(y+h>-140&&y<H+140)K.draw(it,x,y,w,h);y+=h;g=it.gap??14}return y}
/* 自分で描く時の道具。座標は部品の左上が(0,0) */
function painter(it,ox,oy){return{
 glass(o){const w=o.width,h=o.height,cx=ox+o.x+w/2,cy=oy+o.y+h/2,m=matl(o);if(o.radius!=null)m.r=o.radius;if(o.onTap||o.id){btn('g1',cid(it)+'/'+(o.id||o.x+','+o.y),cx,cy,w,h,m,(a,b,k)=>{if(o.text)text('l1',String(o.text),a,b,o.size||15,600,m.tint&&!m.clear?[1,1,1,1]:ink(),'c',k);if(o.icon)icon('l1',o.icon,a,b,o.iconSize||22,m.tint&&!m.clear?[1,1,1,1]:ink(),k)},()=>call(o.onTap))}
  else{const A=m.clear?{}:adapt(E(cid(it)+'/'+o.x+','+o.y),cx,cy,w,h);glass('g1',[[cx,cy,w/2,h/2,Math.min(o.radius??h/2,w/2,h/2)]],Object.assign({},A,m))}},
 rect(o){rect(o.front?'l1':'base',ox+o.x,oy+o.y,o.width,o.height,o.radius||0,color(o.color||'blue',o.opacity),o.color2?color(o.color2,o.opacity):undefined)},
 text(s,x,y,o={}){text(o.behind?'base':'l1',String(s),ox+x,oy+y,o.size||15,o.weight||600,o.color?color(o.color,o.opacity):ink(o.opacity??1),(o.align||'left')[0]==='l'?'l':'c')},
 icon(n,x,y,o={}){icon(o.behind?'base':'l1',n,ox+x,oy+y,o.size||22,o.color?color(o.color,o.opacity):ink(o.opacity??1))}}}
const TOP=()=>M.header?76:24;
function page(i,y){return flow(M.pages[i].items,20,y,W-40)}
/* 一番上にいる時は、上の帯は出ない(実測) */
const topK=()=>ss(0,26,sc[tab]);
const NT=()=>M.pages.length>1?M.pages.length:0,hasMini=()=>NT()>0&&O.minimize!==false;
const botH=()=>NT()?(M.accessory?120:62):M.accessory?48.5:0;
const cellW=()=>(W-42)*.99/Math.max(3,NT());
function bars(){const n=NT(),ac_=M.accessory,m=cl(mini.x,-.05,1.05),bt=H-sB-14;/* 下のバー */
 const M_=21,bh=62,ph=48.5,bS=1+.041*E('tab').p.x,mp=mY.x,mw=mW.x,cy0=bt-bh/2,cyM=bt-ph/2,FW=W-2*M_;
 /* 幅が広い画面ではタブ1個を約113ptまでにして中央に寄せる */
 const BW=n?Math.min(FW,n<3?FW*(n/3+.12):Math.max(333,n*113)):FW,PW=n?BW*(1/n+.0047):0,pit=n>1?((BW-10)-PW)/(n-1)*bS:0,cell=PW;
 let A=n||ac_?adapt(E('bars'),W/2,bt-54,W-60,108):null;
 const lw=mx(BW*bS,ph,m),lh=mx(bh*bS,ph,m),cy=mx(cy0,cyM,m),lx=mx(W/2,M_+6.7+ph/2,cl(m)),rw=mx(cell,ph,m),rx=mx(W/2+BW/2-4-cell/2,W-M_-6.7-ph/2,cl(m)),rhh=mx(bh,ph,m);
 if(n){const L0=n?[[mx(W/2-(BW/2)*bS,M_+6.7,cl(m))+lw/2,cy,lw/2,lh/2,lh/2]]:[];if(m>.02)L0.push([rx,cy,rw/2,rhh/2,rhh/2]);glass('g2',L0,Object.assign({k:14,bz:16,th:24},A))}
 if(ac_){inkD=A.dkv;const pw=mx(FW,FW-2*ph-40.2,n?mw:0),py=n?mx(bt-bh-10-ph/2,cyM,mp):cyM,q=shape('pl0',W/2,py,pw,ph,ph/2),I=ac_.color?SB[ac_.color]||color(ac_.color):SB.pink,mm=n?cl(m):0;glass('g2',[q.s],Object.assign({T:q.T,bz:15,th:22},A));
  if(ac_.icon)icon('l2',ac_.icon,q.x-pw/2+23.5,q.y-1.5*mm,20,I);const x0=ac_.icon?41:20,full=String(ac_.text??''),sh_=n&&mT&&now-mAt>1.05;text('l2',clip(sh_?ac_.shortText??full:full,14.6,600,pw-x0-(ac_.action&&mm<.98?48:16)),q.x-pw/2+x0,q.y-2.4*mm,14.6,600,ink(),'l');
  hit(W/2-pw/2,py-ph/2,pw,ph,{id:'pl0',bar:1,tap(){call(ac_.onTap,ac_)}});
  if(ac_.action&&m<.98){icon('l2',ac_.action,q.x+pw/2-26,q.y,18,ink(1-mm));if(m<.5&&ac_.onAction)hit(W/2+pw/2-52,py-ph/2,52,ph,{id:'pl0',bar:1,tap(){call(ac_.onAction,ac_)}})}inkD=null}
 if(n){inkD=A.dkv;const on=cl(lens.on.x,0,1),tx=i=>W/2+(i-(n-1)/2)*pit,Z=n-1;
 if(!lens.live){lens.x.set(tx(tab));lens.live=true}
 if(!lens.drag)lens.x.t=tx(tab);lens.x.k=137;lens.x.z=calm?1:.65;
 if(m<.5&&on<.98)rect('p2',lens.x.x-cell/2,cy0-(bh-8)/2,cell,bh-8,(bh-8)/2,ink(.10*(1-on)*(1-m*2)));
 const ta=ss(.45,0,m);
 M.pages.forEach((pg,i)=>{const sel=i===tab,near=1-cl(Math.abs(lens.x.x-tx(i))/(cell*.6)),left=i===tab&&i<Z||i===0&&tab===Z,a=m>.02?(left||i===Z?1:ta):1,ic=pg.icon||'dots',nm=pg.label||pg.title||'';
  let x=tx(i);if(i===Z)x=mx(x,rx,cl(m));else if(left)x=mx(x,mx(W/2-(BW/2)*bS,M_+6.7,cl(m))+lw/2,cl(m));
  const y=mx(cy0-(nm?7.2:0),cyM,cl(m)),b=cl(near*1.6)*(1-on),bc=ink().map((v,j)=>j<3?mx(v,SB.blue[j],m>.5?(sel?1:0):b):a);
  icon('l2',ic,x,y,28,bc);if(nm)text('l2',nm,x,cy0+14.6,9.6,600,[bc[0],bc[1],bc[2],ta]);
  icon('l2b',ic,x,y,28,SB.blue);if(nm)text('l2b',nm,x,cy0+14.6,9.6,600,SB.blue)});
 if(on>.01&&m<.5){const J=lens.j.x*on;L.lens=[[[lens.x.x,cy0,(cell/2+11.75*lens.on.x)*Math.exp(J),(bh/2-4+10.75*lens.on.x)*Math.exp(-1.14*J),46]],{op:ss(0,.35,on)}]}
 /* 指のずれは最初に触った位置からの相対。端のタブより外へは3.6ptしか行かない */
 if(m<.5)hit(W/2-BW/2-6,cy0-bh/2,BW+12,bh,{id:'tab',bar:1,free:true,nomove:true,down(px){const i=cl(Math.round((px-tx(0))/pit),0,Z);lens.drag=true;lens.on.t=1;lens.g=px-tx(i);lens.x.t=tx(i)},move(px){lens.x.t=rub(px-lens.g,tx(0)-3,tx(Z)+3)},up(){lens.drag=false;lens.until=now+.07;go(cl(Math.round((lens.x.t-tx(0))/pit),0,Z))}});
 else{hit(M_,cyM-24,ph+8,48,{id:'mx0',bar:1,tap(){if(tab===Z)go(0);mini.t=0}});hit(rx-26,cyM-24,52,48,{id:'mx1',bar:1,tap(){go(Z);mini.t=0}})}}
 if(fadeK>.01)for(const z of L.l2)if(z[0]==='s'){const c=z[4],y=c[0]*.3+c[1]*.59+c[2]*.11;z[4]=[mx(c[0],y,fadeK),mx(c[1],y,fadeK),mx(c[2],y,fadeK),c[3]*(1-.5*fadeK*(Math.abs(c[0]-c[2])>.2?1.2:z[1].iw<40?.36:.12))]}
 /* 上のバー */
 inkD=null;const h=M.header;if(!h)return;const ty=sT+36,tk=topK(),tO={sm:1-tk,wv:.46*tk,rw:.52+.09*(1-tk)};
 if(h.menu){E('more').rc=[38,ty,44,44];E('more').hold=true;btn('g2','more',38,ty,44,44,{...tO},(x,y,k)=>icon('l2',h.menuIcon||'dots',x,y,27,ink(),k),()=>menu({...(Array.isArray(h.menu)?{items:h.menu}:h.menu),from:'more'}))}
 const B=h.buttons||[],nb=B.length,act=h.action,gy=ov&&ov.kind!=='menu'?cl(ov.s.x):0;let R=W-15.5;const sh_=[];let tq=null,gq=null,uw=0;
 const ac=act?color(act.color||'blue'):null,tb=ac?[mx(ac[0],.705,gy),mx(ac[1],.695,gy),mx(ac[2],.71,gy),1]:null;
 if(act){uw=Math.max(44,txt(act.text||'',15,700).iw+32.7);tq=shape('top',R-uw/2,ty,uw,44,22);R-=uw+11.3}
 const gw=nb?Math.max(44,57*nb-6.3):0,gx=R-gw/2;if(nb){gq=shape('grp',gx,ty,gw,44,22);sh_.push(gq.s)}if(tq)sh_.push(tq.s);
 if(sh_.length){const A2=adapt(E('grpA'),nb?gx:R,ty,gw||44,44),pt=tq&&(!gq||tq.T[2]>gq.T[2])?tq:gq;
  /* 1つの容器に入った2つのガラス。押してふくらむと間が縮まり、水滴のようにつながる */
  glass('g2',sh_,Object.assign({...tO,k:5+12*cl(Math.max(tq?tq.T[2]:0,gq?gq.T[2]:0)),bz:14,th:26,T:pt.T},nb&&tb?{tB:tb}:tb?{tint:tb}:{},A2));inkD=A2.dkv;
  B.forEach((b,i)=>{const o=(i-(nb-1)/2)*57,x=gq.x+o*gq.k,e=E('hb'+i),d=e.gd||(e.gd=new Sp(0,...SLOW)),hid='hb'+i,nm=b.on&&b.iconOn||b.icon||'dots';e.hold=!!b.menu;d.t=g&&g.h&&g.h.ix===i&&g.h.id==='grp'?1:0;d.k=d.t?900:120;const c=(b.on?SB[b.color||'blue']||color(b.color):b.color&&b.on==null?SB[b.color]||color(b.color):ink()).slice();c[3]=(1-.76*cl(d.x))*(1-.18*gy);
   icon('l2',nm,x-.6,gq.y,nm.startsWith('star')?29.5:27,c,gq.k);hit(gx+o-28.5,ty-22,57,44,{id:'grp',ix:i,hid:b.menu?hid:'',bar:1,tap(){if(b.on!=null)b.on=!b.on;if(b.menu){E(hid).rc=[gx+o,ty,44,44];menu({...(Array.isArray(b.menu)?{items:b.menu}:b.menu),from:hid})}call(b.onTap,b)}})});inkD=null;
  if(act){text('l2',act.text||'',tq.x,tq.y,15,700,act.textColor?color(act.textColor):[1,1,1,mx(1,.72,gy)],'c',tq.k);hit(tq.x-uw/2,ty-22,uw,44,{id:'top',bar:1,tap(){call(act.onTap,act)}})}}}
const rub=(v,a,b)=>v<a?a-3.6*(1-Math.exp((v-a)/3.6)):v>b?b+3.6*(1-Math.exp((b-v)/3.6)):v;
let glide=0;function go(i,quiet){if(i===tab||!M.pages[i])return;tab=i;sv=0;mini.t=0;dirty=3;for(const k in el)if(el[k].tx2)el[k].live=false;if(!quiet)call(O.onPage,i,M.pages[i])}
/* 実測(録画22秒ぶんの指と枠): 指が中にある間は動かず、外に出ると引っぱられる。
   上の辺と下の辺が別のばねなので、動き出しで伸び縮みする。横幅は高さの変化の2倍だけ逆に動く */
/* 縦に長いメニューほど大きく・遠くまで引っぱられる: 高さ163ptと384ptの実測の間をつなぐ */
function pull(o,tx,ty,w,h){const L_=cl((h-163)/221,0,1.1),A_=mx(5.73,67,L_),c_=mx(52.7,405,L_),in_=mx(15,-59,L_);if(!o.pl)o.pl={t:new Sp(0,111,.229),b:new Sp(0,126,.544),x:new Sp(0,111,.4),lx:0,ly:0,vx:0,vy:0,n:0};const p=o.pl,on=g&&g.h&&!g.scroll&&!o.out&&(g.h.id==='held'||/^i\d/.test(g.h.id));let X=0,Y=0;
 const dt=Math.max(.004,now-p.n);if(on&&p.on&&now>p.n){p.vx=cl((g.lx-p.lx)/dt,-3000,3000);p.vy=cl((g.ly-p.ly)/dt,-3000,3000)}else if(!on)p.vx=p.vy=0;p.on=on;p.n=now;if(on){p.lx=g.lx;p.ly=g.ly;
  const f=(v,a,b,q)=>{const u=v<a+in_?v-a-in_:v>b-in_?v-b+in_:0;return u?Math.sign(u)*A_*(1-Math.exp(-Math.abs(u)/c_))+.00323*(1-cl(L_))*q:0};{const v=g.lx,a=tx-w/2,b=tx+w/2,u=v<a+in_?v-a-in_:v>b-in_?v-b+in_:0;X=u?Math.sign(u)*mx(1.82,7,L_)*(1-Math.exp(-Math.abs(u)/mx(52.7,12,L_)))+.00103*(1-cl(L_))*p.vx:0}Y=f(g.ly,ty-h/2,ty+h/2,p.vy)}
 const e=calm?0:mx(.205,.34,L_)*Math.abs(Y);p.t.k=mx(111,588,L_);p.b.k=mx(126,588,L_);if(!calm){p.t.z=mx(.229,.44,L_);p.b.z=mx(.544,.44,L_)}p.wk=mx(1.66,.94,cl(L_));p.t.t=Y-e;p.b.t=Y+e;p.x.t=X;return p.b.x-p.t.x}

function kill(){for(const q of[ov.s,ov.dy,ov.h,...(ov.pl?[ov.pl.t,ov.pl.b,ov.pl.x]:[]),...(ov.m||[])]){const i=all.indexOf(q);if(i>=0)all.splice(i,1)}ov=null}
const OP={menu:[503,.72],act:STD,pop:STD,alert:[520,1],sheet:SLOW};
function tune(q,k,z,t){q.k=k;q.z=calm?1:z;q.t=t}
/* メニューの玉: 横・縦・高さ・ボタン・文字の屈折を別々のばねで動かす(録画4回分の輪郭に当てはめた値) */
function menuTo(o,n){const[w,h,y,b,q]=o.m;if(n){tune(w,503,.72,1);tune(h,503,.8,1);tune(y,377,.97,1);tune(b,7000,1,0);tune(q,190,1,0);o.bd=0}
 else{tune(w,272,1,0);tune(h,272,1,0);tune(y,484,1,0);tune(q,2500,1,1);w.v=Math.min(w.v,0)-5*w.x;h.v=Math.min(h.v,0)-5*h.x;y.v+=calm?0:36*cl(w.x);o.bd=now+.075}}
function open(kind,id){if(ov){if(!ov.out)return;if(ov.id===id&&ov.kind===kind){ov.out=0;tune(ov.s,...OP[kind],1);if(ov.m)menuTo(ov,1);return}kill()}
 const f=E(id).rc||[W/2,H/2,60,44];ov={kind,id,f:f.slice(),s:new Sp(0,...OP[kind]),dy:new Sp(0,260,.85),lv:0};ov.s.t=1;
 if(kind==='menu'){ov.m=[new Sp(.3),new Sp(.3),new Sp(0),new Sp(1),new Sp(1)];menuTo(ov,1);if(!calm){ov.m[0].v=1.3;ov.m[1].v=6;ov.m[2].v=38}}}

/* 結果はPromiseで返す: 選んだ番号 / 何も選ばず閉じたら -1 */
function finish(v){if(ov&&ov.done){const d=ov.done;ov.done=null;d(v)}}
function close(v){if(ov&&!ov.out){finish(typeof v==='number'?v:-1);if(!ov)return;ov.out=1;dirty=3;tune(ov.s,{sheet:306,menu:272,act:1600,pop:1600,alert:700}[ov.kind],1,0);if(ov.m)menuTo(ov,0);if(ov.h)ov.h.t=ov.h.x}}
const show=(kind,o)=>new Promise(res=>{let f=o.from,id='_api';if(Array.isArray(f))E(id).rc=f.slice(0,4);else if(f&&el[f]&&el[f].rc)id=f;else{const it=f&&M.byId.get(f);id=it&&el[cid(it)]&&el[cid(it)].rc?cid(it):lastId&&el[lastId]&&el[lastId].rc?lastId:id;if(id==='_api')E(id).rc=null}
 dirty=3;if(ov&&!(ov.out&&ov.id===id&&ov.kind===kind)){finish(-1);kill()}open(kind,id);ov.o=o;ov.done=res;ov.lt=undefined});
function menu(o){const a=(o.items||[]).map(z=>typeof z==='string'?{text:z}:z);return show('menu',{...o,items:a})}
const B1=(b,d)=>(b&&b.length?b:d).map(z=>typeof z==='string'?{text:z}:z);
function overlay(){const hs=hits.slice();overlay0();if(ov&&ov.out){hits.length=0;hits.push(...hs)}}
function overlay0(){if(!ov||!ov.o)return;const s=ov.s.x,o=ov,u_=ov.o,c=W/2;if(o.bd&&now>o.bd){o.bd=0;tune(o.m[3],676,1,1)}
 hits.length=0;hit(0,0,W,H,{id:'dim',tap:()=>close()});const pick=(i,z)=>()=>{close(i);z&&call(z.onTap,z,i)};
 if(o.kind==='act'||o.kind==='pop'){const pp=o.kind==='pop',bs=pp?[]:B1(u_.buttons,['OK']),w=pp?270:250,tl=pp&&u_.text?wrap(u_.text,14,500,w-44).length:0,hd=!pp&&!u_.title?24:0,h=pp?46+(u_.title?36:0)+tl*20+16*(tl>0)+(u_.title&&tl?20:0):68-hd+52*bs.length,k=mx(.2,1,s),a=cl(s*2.6),up=o.f[1]-o.f[3]/2-14-h>sT+66,by=up?o.f[1]-o.f[3]/2-12:o.f[1]+o.f[3]/2+12,sg=up?-1:1,x=cl(o.f[0],w/2+16,W-w/2-16),y=by+sg*h/2*k,b=(1-cl(s))*1.2,I=ink(a);o.dim=0;
  glass('g3',[[x,y,w/2*k,h/2*k,34*k],[o.f[0],by-sg*3*k,7*k,8*k,5*k]],{op:a,mat:a,k:16*k,sq:2.5,bz:20,th:30});hit(x-w/2,y-h/2,w,h,{id:'pop',tap(){}});
  if(pp){if(u_.title)text('l3',clip(u_.title,17,700,w-44),x-(w/2-22)*k,y-(h/2-32)*k,17,700,I,'l',k,b);if(tl)wrap(u_.text,14,500,w-44).forEach((t,i)=>t&&text('l3',t,x-(w/2-22)*k,y-(h/2-(u_.title?60:32)-20*i)*k,14,500,ink(.7*a),'l',k,b));return}
  if(u_.title)text('l3',clip(u_.title,15,600,w-32),x,y-(h/2-26)*k,15,600,I,'c',k,b);bs.forEach((z,i)=>{const yy=y+(-h/2+70-hd+i*52+22-22)*k;const e=el['i'+i];rect('l3',x-(w/2-16)*k,yy-22*k,(w-32)*k,44*k,22*k,ink((.10+(e?.08*e.p.x:0))*a));text('l3',clip(z.text,16,600,w-56),x,yy,16,600,z.destructive?[PINK[0],PINK[1],PINK[2],a]:z.color?color(z.color,a):I,'c',k,b);hit(x-w/2+16,yy-22,w-32,44,{id:'i'+i,tap:pick(i,z)})})}
 if(o.kind==='menu'){const it=u_.items,N=it.length,bgm_=!!u_.title||N>6,lt=!u_.dark,top=u_.title?38:8,seps=[];let gs=0;it.forEach((z,i)=>{if(z.separator&&i)gs+=20;seps.push(gs)});
  const rh=bgm_?Math.min(42,(H-sT-sB-120-gs)/N):43,w=u_.width||(bgm_?245:251),h=N*rh+gs+(top===38?50:16);let ty=o.f[1]-o.f[3]/2+h/2-(lt?4:0);if(ty+h/2>H-90)ty=o.f[1]+o.f[3]/2-h/2;ty=cl(ty,h/2+sT+10,Math.max(h/2+sT+10,H-h/2-16));const tx=cl(o.f[0],w/2+12,W-w/2-12);
  const[sw,sh,sy,sb,sq_]=o.m.map(q=>q.x),pH=pull(o,tx,ty,w,h),pC=(o.pl.t.x+o.pl.b.x)/2,m=Math.max(0,sw),cw=w*m-o.pl.wk*pH*cl(m),ch=h*Math.max(0,sh)+pH,dy=ty-o.f[1],yy0=pC+o.f[1]+(Math.abs(dy)>70?dy*sy/(1+Math.max(0,sy-1)*(1-70/Math.abs(dy))):dy*sy),x=mx(o.f[0],tx,cl(m*1.15))+o.pl.x.x,q=cl(sq_),r=mx(34,Math.min(cw,ch)/2,Math.pow(q,.4));
  const a=o.out?cl((m-.8)*5):ss(.55,.93,m),b=(1-cl(o.out?a:ss(.6,1,m)))*2.6,B=lt?ink():[1,1,1,1],C=[B[0],B[1],B[2],a],V=v=>[B[0],B[1],B[2],v*a],Dk=o.out?ss(.3,1.05,m)*.85:cl((m-.4)/.55),op=o.out?mx(1,.56,ss(.28,.5,m))+.44*ss(.93,1,m):1;
  const sh_=[];if(m>.05&&ch>4)sh_.push([x,yy0,cw/2,ch/2,r]);const own=o.lb&&sb>.02;if(own)sh_.push([mx(x,o.f[0],ss(.1,.75,sb)),mx(yy0,o.f[1],ss(.1,.75,sb)),o.f[2]/2*sb,o.f[3]/2*Math.min(1,.55+sb*.5),o.f[3]/2]);
  const hb=own?ss(.55,1,sb)*(1-ss(.05,.4,m)):0;/* 0=メニュー 1=元のボタン */
  if(sh_.length){const u=Math.min(Math.max(cw,own?o.f[2]*sb:0),Math.max(ch,own?o.f[3]:0)),bz=Math.min(u*.345,18.75);glass('g3',sh_,{k:sh_.length>1?26:1,bz,th:bz*cl(1.9+(u-34)*.02,1.9,3.2),dkv:mx(lt?dk.x:mx(dk.x,1,Dk),o.bA?o.bA.dkv:dk.x,hb),op,rw:mx(.54,o.pg?.61:.52,hb),sm:o.pg?hb:0,sh:mx(.45,o.bA?o.bA.sh:.45,hb),sq:sh_.length>1?2:mx(2.5,2,q),T:[g&&g.h?g.lx:0,g&&g.h?g.ly:0,o.out?0:Math.max(0,E('held').p.x,...it.map((_,i)=>E('i'+i).p.x))*.7]});
   /* 文字ごとガラスの縁で曲げる: 中身を描いた絵をもう一度レンズに通す */
   if(q>.01)L.fin=[['g',sh_,{k:sh_.length>1?26:1,bz:Math.max(6,u*.3),th:o.out?0:u*.34*q,mag:[1,1],tint:[0,0,0,0],mat:1,white:0,clear:2,fz:(o.out?0:.75*(1-ss(.62,.98,m))),nr:0,op:1,T:[0,0,0],sh:0,sq:2}]]}
  if(own&&sb>.4){const A=L.l1,B2=L.l2,n0=L.l3.length,al=ss(.45,.95,sb);L.l1=L.l2=L.l3;o.lb(o.f[0],o.f[1],1);L.l1=A;L.l2=B2;for(const q of L.l3.slice(n0)){q[4]=[q[4][0],q[4][1],q[4][2],q[4][3]*al];q[6]=(1-al)*2.5}}
  const mh=bgm_||!it.some(z=>z.icon||z.checked!=null)?48:60,ix=bgm_||it.every(z=>!z.icon)?1:0,fz_=bgm_?15:17;
  const cw_=m>.97&&!o.out?cw:w;if(a>.004&&u_.title)text('l3',clip(u_.title,12,500,w-70),x-(cw_/2-48),yy0-ch/2+24,12,500,V(.5),'l',1,b);
  if(a>.004)it.forEach((z,i)=>{const kh=ch/h,yy=yy0+(-h/2+top+rh*(i+.5)+seps[i])*(o.out||m<.97?1:kh),e=E('i'+i),Q=z.destructive?[PINK[0],PINK[1],PINK[2],a]:z.color?color(z.color,a):z.disabled?V(.35):C,nm=z.checked?'check':z.icon;if(e.p.x>.01&&!z.disabled)rect('l3',x-w/2+8,yy-rh/2+1,w-16,rh-2,(rh-2)/2,V(.12*e.p.x));if(nm)icon('l3',nm,x-(cw_/2-30),yy,bgm_?15:20,Q,1,b);text('l3',clip(z.text,fz_,500,w-mh-22),x-(cw_/2-mh),yy,fz_,500,Q,'l',1,b);if(z.separator&&i)rect('l3',x-(w/2-22),yy-rh/2-10,w-44,1,.5,V(.16))});
  it.forEach((z,i)=>hit(x-w/2,yy0-h/2+top+rh*i+seps[i],w,rh,{id:'i'+i,tap:z.disabled?()=>{}:pick(i,z)}))}
 if(o.kind==='alert'){hits.length=0;hit(0,0,W,H,{id:'dim',tap(){}});const bs=B1(u_.buttons,['OK']),n=bs.length,w=320,ml=u_.message?wrap(u_.message,14,400,w-56).length:0,tl=u_.title?wrap(u_.title,16.2,700,w-56).length:0,ex=(ml-1)*20+(tl-1)*21+(n>2?(n-1)*53:0),h=Math.max(100,151+ex),ae=E('alb'),k=(o.out?1:mx(1.1,1,s))*(1+ae.p.x*.009),y=H/2+1.2*Math.tanh(ae.y.x/60),c=W/2+1.2*Math.tanh(ae.x.x/60),a=cl(s),t0=-h/2;hit(c-w/2,y-h/2,w,h,{id:'alb',tap(){}});o.dim=.27*a;glass('g3',[[c,y,w/2*k,h/2*k,34]],{op:a,mat:a,rw:.47,lf:.85,sq:2.5,bz:20,th:30});
  if(tl)wrap(u_.title,16.2,700,w-56).forEach((t,i)=>t&&text('l3',t,c-w/2*k+29.5*k,y+(t0+32.9+21*i)*k,16.2,700,ink(a),'l'));if(ml)wrap(u_.message,14,400,w-56).forEach((t,i)=>t&&text('l3',t,c-w/2*k+28.8*k,y+(t0+60.4+(tl-1)*21+20*i)*k,14,400,ink2(a),'l'));
  bs.forEach((z,i)=>{const two=n===2,bw=two?(w-39.6)/2:w-31.4,x=two?c+(i?1:-1)*(bw/2+4.1):c,yy=(two||n===1?h/2-62.7:h/2-62.7-(n-1-i)*53),e=E('al'+i);rect('l3',x-bw/2*k,y+yy*k,bw*k,47.5*k,23.7*k,ink((.16+.10*e.p.x)*a));text('l3',clip(z.text,15.8,600,bw-24),x,y+(yy+24.6)*k,15.8,600,z.destructive?[PINK[0],PINK[1],PINK[2],a]:z.color?color(z.color,a):ink(a));hit(x-bw/2,y+yy-1,bw,50,{id:'al'+i,tap:pick(i,z)})})}
 if(o.kind==='sheet'){if(o.lv!==o.lt){o.lt=o.lv}const bs=B1(u_.buttons,['閉じる']),tz=u_.text?wrap(u_.text,15,500,W-64):[],need=118+Math.max(0,tz.length-1)*22+(tz.length?0:-30)+bs.length*54+26,half=Math.max(H*.54,Math.min(need,H*.8)),fl=H-sT-10,ht=mx(half,fl,o.lv);if(!o.h){o.h=new Sp(half,...SLOW)}if(!o.gr&&!o.out)o.h.t=ht;const hh=o.h.x,f=cl((hh-half)/Math.max(1,fl-half)),a=cl(s),ins=mx(8,0,f),y=H-ins-hh+(1-s)*(hh+30);
  o.dim=.22*a*(1-f*.5);const g=mx(dk.x?.13:.97,dk.x?.13:.97,f);glass('g3',[[c,y+hh/2,W/2-ins,hh/2,[40,40,mx(40,0,f),mx(40,0,f)]]],{tint:[g,g,g,ss(.45,1,f)],sq:2.5,bz:22,th:34});
  rect('l3',c-20,y+9,40,5,2.5,ink(.35));if(u_.title)text('l3',clip(u_.title,20,700,W-64),c,y+52,20,700);tz.forEach((t,i)=>t&&text('l3',t,c,y+82+22*i,15,500,ink(.8)));
  hit(0,y,W,hh,{id:'sh',free:true,nomove:true,down(px,py){o.g=py+hh;o.gr=true;o.vy=0;o.mt=now},move(px,py){const n=o.g-py;const dt=Math.max(.008,now-o.mt);o.vy=mx(o.vy,(n-o.h.t)/dt,.6);o.mt=now;o.h.t=Math.min(n,fl+14);o.h.x=mx(o.h.x,o.h.t,.6)},up(){o.gr=false;if(now-o.mt>.08)o.vy=0;const n=o.h.t+cl(o.vy,-3000,3000)*.12;if(n<half*.72)close();else o.lv=u_.expand!==false&&n>(half+fl)/2?1:0}});
  const y1=y+118+Math.max(0,tz.length-1)*22-(tz.length?0:30);bs.forEach((z,i)=>{const e=E('shc'+i),p=e.p.x,q=1+p*.05,bw=Math.min(W-64,Math.max(140,txt(z.text,16,700).iw+56)),yy=y1+22+i*54,col=z.destructive?PINK:z.color?color(z.color):i?ink(.10):BLUE;rect('l3',c-bw/2*q,yy-22*q,bw*q,44*q,23,[col[0],col[1],col[2],col[3]??1]);text('l3',z.text,c,yy,16,700,i&&!z.destructive&&!z.color?ink():[1,1,1,1]);hit(c-bw/2,yy-22,bw,44,{id:'shc'+i,tap:pick(i,z)})})}}
/* ---------- 描画 ---------- */
function items(a){for(const i of a){if(i[0]==='r'){const[,x,y,w,h,r,c,c2]=i;if(y>H||y+h<0||c[3]<=0&&c2[3]<=0)continue;run('rect',[x-1,y-1,w+2,h+2],{b:[x+w/2,y+h/2,w/2,h/2],r:Math.min(r,w/2,h/2),c,c2,dp:D})}
 else if(i[0]==='s'){const[,s,x,y,c,k,l]=i;if(c[3]<=.004||y<-60||y>H+60)continue;const w=s.w*k,h=s.h*k;let X=x-w/2,Y=y-h/2;if(k===1&&!l){X=Math.round(X*D)/D;Y=Math.round(Y*D)/D}run('spr',[X,Y,w,h],{t:at,uv:s.u,c,lod:l})}}}
/* 光は指先から始まり、近くのガラスにも届く */
let GT=null;function glasses(a,t,b){const G=GT&&GT.e.p.x>.01&&(a===L.g3||!ov)?[GT.e.tx,GT.e.ty,GT.e.p.x*.75]:null;for(const[,s,o]of a){/* 実測: 押すとガラス全体が同じだけ明るくなる。高さ44で約.32、100で約.20 */const pw=a!==L.g3&&o.clear<1.5?o.T[2]*mx(.32,.20,cl((Math.min(s[0][2],s[0][3])*2-44)/56))*(1-.7*(o.dkv??dk.x))*(1-o.tint[3]):0;if(G&&o.T[2]<=0&&!o.dead&&o.clear<1.5)o.T=G;let x0=1e9,y0=1e9,x1=-1e9,y1=-1e9;for(const q of s){x0=Math.min(x0,q[0]-q[2]);x1=Math.max(x1,q[0]+q[2]);y0=Math.min(y0,q[1]-q[3]);y1=Math.max(y1,q[1]+q[3])}
 if(y1<-50||y0>H+50||o.op<=0)continue;const P=44;const B=new Float32Array(24),R=new Float32Array(24);s.forEach((q,i)=>{B.set(q.slice(0,4),i*4);R.set(Array.isArray(q[4])?q[4]:[q[4],q[4],q[4],q[4]],i*4)});
 run('glass',[x0-P,y0-P,x1-x0+2*P,y1-y0+2*P],{t,b,wv:o.wv!=null?o.wv:a===L.g2?.46:a===L.g3?.46:0,lf:o.lf||0,n:s.length,B,R,K:o.k,sq:o.sq,mag:o.mag,fz:o.fz||0,rw:o.rw??.52,nr:o.nr??1,sm:o.sm||0,cres:o.cres||0,ta:(LESS.matches?.45:(set_.tr-.5)*.9),ce:MORE.matches?2:0,two:o.tB?1:0,tB:o.tB||[0,0,0,0],dk:o.dkv??dk.x,dp:D,ca:set_.ca*2*(o.ca||0),rf:set_.ref*2,sh:o.sh,tint:o.tint,P:[o.mat,Math.max(o.white,pw),o.clear,o.op],T:o.T,Z:[Math.max(o.bz,2),Math.max(o.th,2)]})}}
/* 閉じ終わったら、描き始める前に片付ける。途中で片付けると元のボタンが1コマ消える */
function settle(){if(ov&&ov.out&&ov.s.x<.012&&(!ov.m||ov.m[3].x>.992&&ov.m[0].x<.02))kill()}
function build(){L={base:[],g0:[],l0:[],g1:[],l1:[],g2:[],p2:[],l2:[],l2b:[],g3:[],l3:[],lens:null,fin:null};hits=[];fadeK=ov&&ov.kind!=='menu'?cl(ov.s.x):0;
 const y0=sT+TOP()-sc[tab],end=page(tab,y0)+sc[tab];sH[tab]=Math.max(0,end+(botH()?botH()+30:28)+sB-H);bars();overlay()}
function frame(){settle();if(video&&(!(video instanceof HTMLVideoElement)||video.readyState>=2))setTex(video,...dim(video));syncColors(cl(dk.x));/* 文字の置き場が途中で作り直されたら、もう一度組み立てる */let n=0;do{redo=false;build()}while(redo&&++n<3);
 if(aD)pushAtlas();const cp=(x,s,dim=0)=>{to(x);gl.disable(gl.BLEND);run('copy',full(),{t:s.t,dim});gl.enable(gl.BLEND)};
 to(F.a);run('bg',full(),{m:bgm,sc:sc[tab],dp:D,t:bgm===7?tt:photo?photo.t:at,as:flatBg?W/H:phA});items(L.base);
 let cur=F.a;if(L.g0.length){const b=blur(F.a,F.bz);cp(F.f,F.a);glasses(L.g0,F.a.t,b);items(L.l0);cur=F.f}
 let b=blur(cur,F.bx);cp(F.b,cur);sense(cur.t);to(F.b);glasses(L.g1,cur.t,b);items(L.l1);
 b=blur(F.b,F.by,1);to(F.c);const m=cl(mini.x);run('edge',full(),{t:F.b.t,b,e:[M.header?sT+106-(1-topK())*170:-90,H-sB-14-mx(botH(),48.5,NT()?m:0)-mx(14,9.7,m),botH()&&M.pages[tab].edge!==false?1:0],dk:dk.x});
 /* 端のぼかしを含めた絵をガラスの下地に */
 cp(F.d,F.c);to(F.c);glasses(L.g2,F.d.t,b);items(L.p2);
 if(L.lens){cp(F.d,F.c);items(L.l2b);const lb=blur(F.d,F.bz);to(F.c);items(L.l2);
  const o=L.lens[1];glasses([['g',L.lens[0],{k:1,sq:2,mag:[.97,.87],tint:[0,0,0,0],mat:1,white:0,clear:2,op:o.op,T:[0,0,0],bz:10,th:mx(1,15,ss(.35,1,lens.on.x)),ca:1.6,sh:.8}]],F.d.t,lb)}
 else{to(F.c);items(L.l2)}
 let last=F.c;if(ov&&L.g3.length){cp(F.d,F.c,ov.dim||0);const x=blur(F.d,F.by,1);cp(F.e,F.d);glasses(L.g3,F.d.t,x);if(L.fin){cp(F.f,F.e);items(L.l3);const z=L.fin[0][2].fz>.01?blur(F.f,F.by):x;to(F.e);glasses(L.fin,F.f.t,z)}else items(L.l3);last=F.e}
 if(aD){dirty=2}
 to(null);gl.disable(gl.BLEND);run('copy',full(),{t:last.t,dim:0});gl.enable(gl.BLEND)}


/* ---------- 背景 ---------- */
function setTex(src,w,h){if(!photo){const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);for(const[a,v]of[[gl.TEXTURE_MIN_FILTER,gl.LINEAR],[gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE]])gl.texParameteri(gl.TEXTURE_2D,a,v);photo={t}}gl.bindTexture(gl.TEXTURE_2D,photo.t);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,src);phA=w/h}
const dim=s=>[s.videoWidth||s.naturalWidth||s.width||1,s.videoHeight||s.naturalHeight||s.height||1];
function isDark(s){const q=document.createElement('canvas');q.width=q.height=8;const y=q.getContext('2d',{willReadFrequently:true});y.fillStyle='#fff';y.fillRect(0,0,8,8);y.drawImage(s,0,0,8,8);const p=y.getImageData(0,0,8,8).data;let l=0;for(let i=0;i<256;i+=4)l+=(p[i]*.3+p[i+1]*.59+p[i+2]*.11)/64;return l<110}
function theme(d){if(d!=null)bgDark=d;const t=O.theme||'auto';if(!['auto','light','dark'].includes(t))throw err('BAD_THEME','themeは auto / light / dark のどれか: '+t);forced=t!=='auto';dk.t=t==='dark'||t==='auto'&&bgDark?1:0;dirty=3}
function flat(c){const q=document.createElement('canvas');q.width=4;q.height=256;const x=q.getContext('2d'),a=x.createLinearGradient(0,0,0,256);c.forEach((k,i)=>a.addColorStop(c.length>1?i/(c.length-1):0,k));x.fillStyle=a;x.fillRect(0,0,4,256);return q}
let bgDark=false,bgN=0,flatBg=false;async function background(b){const my=++bgN;b=b??'grid';
 if(typeof b==='string'&&b in BG){video=null;bgm=BG[b];M.bg=b;theme(bgm===2);return}
 let s=b,fl=false;if(typeof b==='string'){if(SYS[b]||CSS.supports('color',b)){s=flat([SYS[b]?SYS[b][0]:b]);fl=true}else{const im=new Image();if(!/^(data|blob):/.test(b))im.crossOrigin='anonymous';im.src=b;try{await im.decode()}catch(_){throw err('BAD_IMAGE','背景の画像を読み込めません: '+b.slice(0,120))}s=im}}
 else if(Array.isArray(b)){s=flat(b.map(c=>SYS[c]?SYS[c][0]:c));fl=true}
 else if(typeof Blob!=='undefined'&&b instanceof Blob)s=await createImageBitmap(b);
 else if(!(b instanceof Element)&&!('width'in b))throw err('BAD_BACKGROUND','背景は 名前 / 色 / 色の配列 / 画像のURL / 画像・動画・canvasの要素 / File で渡してください');
 if(s instanceof HTMLImageElement&&!s.complete)await s.decode();if(s instanceof HTMLVideoElement&&s.readyState<2)await new Promise(r=>s.addEventListener('loadeddata',r,{once:true}));
 if(my!==bgN||dead)return;let[w,h]=dim(s),u=s;if(Math.max(w,h)>2048&&!(s instanceof HTMLVideoElement)){const k=2048/Math.max(w,h),q=document.createElement('canvas');q.width=Math.round(w*k);q.height=Math.round(h*k);q.getContext('2d').drawImage(s,0,0,q.width,q.height);u=q}
 let d;try{d=isDark(s);setTex(u,w,h)}catch(e){throw err('BAD_IMAGE','この画像は別サイトの制限(CORS)で使えません')}video=s instanceof HTMLVideoElement||O.animate&&s instanceof HTMLCanvasElement?s:null;flatBg=fl;bgm=3;M.bg=b;theme(d)}
const on=(t,f,o)=>cv.addEventListener(t,f,{...o,signal:ctl.signal});
const ctl=new AbortController();
/* ---------- 入力 ---------- */
let g=null;const pos=e=>{const r=cv.getBoundingClientRect();return[(e.clientX-r.left)/Zm,(e.clientY-r.top)/Zm]};
on('pointerdown',e=>{if(g||e.button>0)return;const[x,y]=pos(e);try{cv.setPointerCapture(e.pointerId)}catch(_){}const pv=sv;sv=0;glide=0;let h=null;for(let i=hits.length-1;i>=0;i--){const q=hits[i];if(x>=q.x&&x<=q.x+q.w&&y>=q.y&&y<=q.y+q.h){h=q;break}}
 g={pid:e.pointerId,h,x,y,lx:x,ly:y,t:performance.now(),scroll:false,pv,t0:performance.now()};if(h&&h.id[0]!=='_'&&(!h.free||h.glow)&&!h.plain&&h.id!=='dim')GT={e:E(h.id)};if(h){const q=E(h.id);q.p.t=1;q.x.t=q.y.t=0;q.tx=x;q.ty=y;h.down&&h.down(x,y);h.move&&!h.nomove&&h.move(x,y);if(h.id.startsWith('u:'))lastId=h.id;else if(h.id==='grp'&&h.hid)lastId=h.hid;else if(h.id==='more')lastId='more'}dirty=2});
on('pointermove',e=>{if(!g||e.pointerId!==g.pid)return;const[x,y]=pos(e),dx=x-g.x,dy=y-g.y,h=g.h,n=performance.now();
 if(!g.scroll&&!ov&&!(h&&(h.free||h.grab||h.bar))&&Math.abs(dy)>8&&Math.abs(dy)>Math.abs(dx)){g.scroll=true;if(h){const q=E(h.id);q.p.t=q.x.t=q.y.t=0}}
 if(g.scroll){let d=g.ly-y;const s=sc[tab];if(s<0&&d<0||s>sH[tab]&&d>0){const o=s<0?-s:s-sH[tab];d*=.55*Math.pow(1-Math.min(.9,o/H),2)}sc[tab]+=d;const dt=Math.max(4,n-g.t);sv=mx(sv,d/dt*1000,.5);auto(d)}
 else if(h){const q=E(h.id);q.tx=x;q.ty=y;if(ov&&(/^i\d/.test(h.id)||h.id==='held'&&Math.hypot(dx,dy)>8)){const n=hits.find(z=>/^i\d/.test(z.id)&&x>=z.x&&x<=z.x+z.w&&y>=z.y&&y<=z.y+z.h);q.p.t=0;if(n){E(n.id).p.t=1;g.h=n;g.x=x;g.y=y}else{g.h={id:'held'};E('held').p.t=1;E('held').tx=x}}else if(h.move){let X=x;if(h.pred&&e.getPredictedEvents){const q=e.getPredictedEvents();if(q.length)X=x+cl(pos(q[Math.min(1,q.length-1)])[0]-x,-14,14)}h.move(X,y)}else if(h.id!=='dim'){q.x.t=dx;q.y.t=dy;if(h.grab){q.x.x=mx(q.x.x,dx,.6);q.y.x=mx(q.y.x,dy,.6)}}}
 g.lx=x;g.ly=y;g.t=n;dirty=2});
function end(e){if(!g||e.pointerId!==g.pid)return;const[x,y]=pos(e),h=g.h;if(h){const q=E(h.id);if(E(h.hid||h.id).dm)E(h.hid||h.id).dm.t=0;q.x.t=q.y.t=0;if(h.hold){q.off=now+h.hold}else q.off=now+.07;if(!g.scroll){if(e.type==='pointerup'){h.pred&&Math.hypot(x-g.x,y-g.y)>2&&h.move(x,y);h.up&&h.up(x,y);if(h.tap&&Math.hypot(x-g.x,y-g.y)<14)h.tap()}else if(h.up)h.up(g.lx,g.ly,true)}}
 if(g.scroll){const n=performance.now();if(n-g.t>70)sv=0;else if(g.pv*sv>0&&n-g.t0<260)sv+=g.pv*.6}g=null;dirty=2}
on('pointerup',end);on('pointercancel',end);
function auto(d){if(!hasMini())return;if(d>1.2&&sc[tab]>30)mini.t=1;else if(d<-1.2||sc[tab]<8)mini.t=0}
on('wheel',e=>{if(ov){e.preventDefault();return}const d=e.deltaY*(e.deltaMode?16:1);if(!sH[tab]||d>0&&sc[tab]>=sH[tab]||d<0&&sc[tab]<=0)return;e.preventDefault();sc[tab]=cl(sc[tab]+d,0,sH[tab]);glide=0;auto(d);dirty=2},{passive:false});
on('keydown',e=>{const k=e.key;if(k==='Escape')close();else if(ov)return;else if((k==='ArrowRight'||k==='ArrowLeft')&&NT()){go(cl(tab+(k==='ArrowRight'?1:-1),0,M.pages.length-1));if(NT()){lens.on.t=1;lens.until=now+.2}}else if(k==='ArrowDown'||k==='ArrowUp'){const d=k==='ArrowDown'?90:-90;sc[tab]=cl(sc[tab]+d,0,sH[tab]);auto(d)}else return;e.preventDefault();dirty=2});
/* ---------- ループ: 動いている間だけ描く ---------- */
let pt=0;function loop(ms){if(dead)return;raf=requestAnimationFrame(loop);const raw=ms-pt;pt=ms;if(manual)return;tick(Math.min(.066,raw/1000||.016),raw)}
/* 指との時間関係(録画5回分): 0.17秒押すと文字が薄くなり、0.45秒で指を置いたまま開く。そのまま滑らせて選べる */
function holdStep(){if(!g||!g.h||g.scroll||ov||!(el[g.h.hid||g.h.id]||0).hold)return false;const id=g.h.hid||g.h.id;if(g.at==null)g.at=now;const e=E(id),t=now-g.at;if(Math.hypot(g.lx-g.x,g.ly-g.y)>14){if(e.dm)e.dm.t=0;return true}
 if(!e.dm)e.dm=new Sp(0,700,1);e.dm.t=t>.17?1:0;
 if(t>.45){e.dm.t=0;const h=g.h;E(h.id).p.t=0;h.tap&&h.tap();g.h={id:'held'};const q=E('held');q.p.t=1;q.tx=g.lx;q.ty=g.ly}return true}
function tick(d,raw){now+=d;let live=!!video||O.animate===true||!!mT&&now-mAt<1.2;if(holdStep())live=true;if(rd.sync)sensed();if(rd.fresh){rd.fresh=false;live=true}if(mPend){live=true;if(now>mPend){mPend=0;mY.t=1}}
 for(const s of all.slice())if(s.step(d))live=true;jellyStep(d);
 for(const k in el){const e=el[k];if(e.off&&now>e.off){e.off=0;if(!(g&&g.h&&g.h.id===k)){e.p.t=0}live=true}else if(e.off)live=true}
 if(lens.until){live=true;if(now>lens.until&&Math.abs(lens.x.x-lens.x.t)<cellW()*.55){lens.until=0;if(!lens.drag)lens.on.t=0}}
 if(!g){const s=sc[tab];if(glide){sc[tab]*=Math.pow(.0005,d);if(sc[tab]<.5){sc[tab]=0;glide=0}mini.t=0;live=true}
  else if(Math.abs(sv)>4||s<0||s>sH[tab]+.5){sc[tab]+=sv*d;sv*=Math.pow(.13,d);const q=sc[tab];if(q<0){sv*=.8;sc[tab]=q*Math.pow(.0002,d);if(q>-.3)sc[tab]=0}else if(q>sH[tab]){sv*=.8;sc[tab]=sH[tab]+(q-sH[tab])*Math.pow(.0002,d)}if(sc[tab]<8)mini.t=0;live=true}}
 if(live&&dirty>0&&!calm&&!manual){slow=raw>21&&raw<200?slow+1:Math.max(0,slow-1);if(slow>14&&qual>.5){slow=0;qual*=.8;resize(true)}}if(live)dirty=2;else if(rd.want&&!rd.sync&&dirty<=0){rd.n=9;dirty=1}if(dirty>0){dirty--;frame()}}

/* ---------- 始まりと終わり ---------- */
const ro=new ResizeObserver(()=>{if(!dead){resize();if(!manual&&dirty>0&&boxW)frame()}});
function reset(){close();for(const a of[sc,sH]){while(a.length<M.pages.length)a.push(0);a.length=M.pages.length}if(tab>=M.pages.length)tab=0;mini.t=0;lens.live=false;for(const k in el)el[k].live=false;wc.clear();dirty=3}
function stopAll(){dead=true;cancelAnimationFrame(raf);ro.disconnect();pr.remove();ctl.abort()}
resize(true);const ready=background(M.bg??O.background);ready.catch(()=>{});ro.observe(box);if(document.fonts&&document.fonts.ready)document.fonts.ready.then(()=>{if(!dead){wc.clear();atlasReset();dirty=3}});raf=requestAnimationFrame(loop);
return{ready,background,theme(){theme()},get theme_(){return dk.t?'dark':'light'},dirty(){dirty=3},reset,go:i=>go(i),scroll(y,o){sv=0;if(o&&o.animate===false||y!==0){sc[tab]=cl(y,0,sH[tab]);if(y<8)mini.t=0}else glide=1;dirty=3},menu,show,close:()=>close(),get page(){return tab},stop:stopAll,save:()=>({tab,sc:sc.slice()}),load(s){tab=Math.min(s.tab,M.pages.length-1);s.sc.forEach((v,i)=>{if(i<sc.length)sc[i]=v});dirty=3},
 dispose(){stopAll();finish(-1);gl.getExtension('WEBGL_lose_context')?.loseContext()},
 tick,manual(v=true){manual=v},get hits(){return hits},get ov(){return ov},get L(){return L},get sc(){return sc},get sH(){return sH},mini,get W(){return W},get H(){return H},get Zm(){return Zm},E}}
/* ================= 外から呼ぶ部分 ================= */
const supported=()=>{try{const c=document.createElement('canvas'),g=c.getContext('webgl2');const ok=!!g;g&&g.getExtension('WEBGL_lose_context')?.loseContext();return ok}catch(_){return false}};
function addIcon(name,path,o={}){if(!/^[Mm]/.test(path))throw err('BAD_ICON','アイコンはSVGのpathのd属性(24×24)で渡してください');IC[name]=(o.stroke?'s':'f')+path;return api}
function create(target,opts={}){
 const box=typeof target==='string'?document.querySelector(target):target;if(!box||!box.appendChild)throw err('NO_TARGET','置き場所が見つかりません: '+target);
 const M={opts:{...opts},pages:[],header:null,accessory:null,byId:new Map(),settings:{ref:.5,blur:.4,ca:.5,tr:.5},bg:null};let n=0,E_=null,gone=false;
 const each=(a,f)=>{for(const it of a||[]){f(it);if(it&&Array.isArray(it.items)&&['row','card','panel'].includes(it.type))each(it.items,f)}};
 const TYPES=['title','heading','text','space','button','glass','slider','toggle','segmented','stepper','group','row','card','panel','list','custom'];
 function index(){M.byId.clear();for(const p of M.pages)each(p.items,it=>{if(!it||typeof it!=='object')throw err('BAD_ITEM','部品は { type:… } の形で渡してください');if(!TYPES.includes(it.type))throw err('BAD_TYPE','部品の種類がわかりません: '+it.type+'（使えるもの: '+TYPES.join(', ')+'）');
   if(it.id!=null){if(M.byId.has(it.id)&&M.byId.get(it.id)!==it)throw err('DUP_ID','同じidが2回使われています: '+it.id);M.byId.set(it.id,it);if(it._id!==it.id)Object.defineProperty(it,'_id',{value:it.id,configurable:true})}else if(it._id==null)Object.defineProperty(it,'_id',{value:'#'+(++n),configurable:true})})}
 function setPages(o){const P=o.pages||(o.items?[{items:o.items}]:null);if(P){M.pages=P.length?P:[{items:[]}];for(const p of M.pages)p.items=p.items||[]}if('header'in o)M.header=o.header||null;if('accessory'in o)M.accessory=o.accessory||null;index()}
 const S1={refraction:'ref',blur:'blur',dispersion:'ca',tint:'tr'};
 function setSettings(o){for(const k in o){if(!S1[k])throw err('BAD_SETTING','設定の名前がわかりません: '+k+'（使えるもの: '+Object.keys(S1).join(', ')+'）');M.settings[S1[k]]=cl(+o[k])}}
 setPages(opts.pages||opts.items?opts:{...opts,items:[]});if(opts.settings)setSettings(opts.settings);
 const cv=document.createElement('canvas');cv.tabIndex=0;cv.setAttribute('role','application');cv.setAttribute('aria-label',opts.label||'Liquid Glass');cv.style.cssText='display:block;touch-action:none;user-select:none;-webkit-user-select:none;outline-offset:3px;-webkit-tap-highlight-color:transparent';box.appendChild(cv);
 const boot=()=>{E_=engine(cv,box,M)};
 try{boot()}catch(e){cv.remove();throw e}
 const lost=e=>{e.preventDefault();E_&&E_.stop()},back=()=>{if(gone)return;const s=E_&&E_.save();boot();s&&E_.load(s)};
 cv.addEventListener('webglcontextlost',lost);cv.addEventListener('webglcontextrestored',back);
 const live=()=>{if(gone)throw err('DESTROYED','destroy() した後は使えません')},K=f=>(...a)=>{live();return f(...a)};
 const app={canvas:cv,
  get:K(id=>M.byId.get(id)),
  set:K((id,o)=>{const it=M.byId.get(id);if(!it)throw err('NO_ID','そのidの部品がありません: '+id);if('id'in o&&o.id!==id||'type'in o&&o.type!==it.type)throw err('FIXED','idとtypeは後から変えられません');Object.assign(it,o);if('items'in o)index();E_.dirty();return app}),
  update:K(o=>{if(o.background!==undefined)app.background(o.background);if(o.settings)app.settings(o.settings);if(o.theme){M.opts.theme=o.theme;E_.theme()}if(o.pages||o.items||'header'in o||'accessory'in o){setPages(o);E_.reset()}return app}),
  refresh:K(()=>{index();E_.dirty();return app}),
  background:K(b=>E_.background(b).then(()=>app)),
  settings:K(o=>{if(!o)return Object.fromEntries(Object.entries(S1).map(([a,b])=>[a,M.settings[b]]));setSettings(o);E_.dirty();return app}),
  go:K(i=>{E_.go(i);return app}),scrollTo:K((y,o)=>{E_.scroll(y,o);return app}),
  menu:K(o=>E_.menu(Array.isArray(o)?{items:o}:o)),alert:K(o=>E_.show('alert',typeof o==='string'?{title:o}:o||{})),actionSheet:K(o=>E_.show('act',Array.isArray(o)?{buttons:o}:o||{})),popover:K(o=>E_.show('pop',typeof o==='string'?{text:o}:o||{})),sheet:K(o=>E_.show('sheet',o||{})),
  close:K(()=>{E_.close();return app}),
  destroy(){if(gone)return;gone=true;cv.removeEventListener('webglcontextlost',lost);cv.removeEventListener('webglcontextrestored',back);E_.dispose();cv.remove()}};
 Object.defineProperties(app,{page:{get:()=>E_.page},theme:{get:()=>E_.theme_},header:{get:()=>M.header},accessory:{get:()=>M.accessory},pages:{get:()=>M.pages},ready:{get:()=>E_.ready},_:{get:()=>E_,enumerable:false}});
 return app}
const api={version:'1.0.0',create,supported,addIcon,get icons(){return Object.keys(IC)},get colors(){return Object.fromEntries(Object.entries(SYS).map(([k,v])=>[k,{light:v[0],dark:v[1]}]))},backgrounds:Object.keys(BG)};
return api});
