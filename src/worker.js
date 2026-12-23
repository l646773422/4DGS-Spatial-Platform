const modules = {};
// BEGIN VENDORED GZIP
/*
(The MIT License)

Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

pako inflate 2.2.0, unmodified upstream distribution.
Source: https://github.com/nodeca/pako/tree/2.2.0
Bundle: https://raw.githubusercontent.com/nodeca/pako/2.2.0/dist/pako_inflate.min.js
SHA-256: bbcaa5e569e289b4904c7e12c45b6785bc41745977091d105086a6cbb0faf832
Licenses: MIT AND Zlib. See PAKO-LICENSE for the MIT license.

The bundled zlib-derived code includes this upstream notice:

(C) 1995-2013 Jean-loup Gailly and Mark Adler
(C) 2014-2017 Vitaly Puzrin and Andrey Tupitsin

This software is provided 'as-is', without any express or implied
warranty. In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would be
   appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be
   misrepresented as being the original software.
3. This notice may not be removed or altered from any source distribution.
*/
modules["gzip"] = (() => {
const exports = {}, module = {exports};
/*! pako 2.2.0 https://github.com/nodeca/pako @license (MIT AND Zlib) */
!function(e,t){"object"==typeof exports&&"undefined"!=typeof module?t(exports):"function"==typeof define&&define.amd?define(["exports"],t):t((e="undefined"!=typeof globalThis?globalThis:e||self).pako={})}(this,(function(e){"use strict";var t=(e,t,i,n)=>{let a=65535&e|0,r=e>>>16&65535|0,o=0;for(;0!==i;){o=i>2e3?2e3:i,i-=o;do{a=a+t[n++]|0,r=r+a|0}while(--o);a%=65521,r%=65521}return a|r<<16|0};const i=new Uint32Array((()=>{let e,t=[];for(var i=0;i<256;i++){e=i;for(var n=0;n<8;n++)e=1&e?3988292384^e>>>1:e>>>1;t[i]=e}return t})());var n=(e,t,n,a)=>{const r=i,o=a+n;e^=-1;for(let i=a;i<o;i++)e=e>>>8^r[255&(e^t[i])];return-1^e};const a=16209;var r=function(e,t){let i,n,r,o,s,l,d,f,h,c,u,w,b,m,k,_,g,p,v,x,y,E,R,A;const Z=e.state;i=e.next_in,R=e.input,n=i+(e.avail_in-5),r=e.next_out,A=e.output,o=r-(t-e.avail_out),s=r+(e.avail_out-257),l=Z.dmax,d=Z.wsize,f=Z.whave,h=Z.wnext,c=Z.window,u=Z.hold,w=Z.bits,b=Z.lencode,m=Z.distcode,k=(1<<Z.lenbits)-1,_=(1<<Z.distbits)-1;e:do{w<15&&(u+=R[i++]<<w,w+=8,u+=R[i++]<<w,w+=8),g=b[u&k];t:for(;;){if(p=g>>>24,u>>>=p,w-=p,p=g>>>16&255,0===p)A[r++]=65535&g;else{if(!(16&p)){if(0==(64&p)){g=b[(65535&g)+(u&(1<<p)-1)];continue t}if(32&p){Z.mode=16191;break e}e.msg="invalid literal/length code",Z.mode=a;break e}v=65535&g,p&=15,p&&(w<p&&(u+=R[i++]<<w,w+=8),v+=u&(1<<p)-1,u>>>=p,w-=p),w<15&&(u+=R[i++]<<w,w+=8,u+=R[i++]<<w,w+=8),g=m[u&_];i:for(;;){if(p=g>>>24,u>>>=p,w-=p,p=g>>>16&255,!(16&p)){if(0==(64&p)){g=m[(65535&g)+(u&(1<<p)-1)];continue i}e.msg="invalid distance code",Z.mode=a;break e}if(x=65535&g,p&=15,w<p&&(u+=R[i++]<<w,w+=8,w<p&&(u+=R[i++]<<w,w+=8)),x+=u&(1<<p)-1,x>l){e.msg="invalid distance too far back",Z.mode=a;break e}if(u>>>=p,w-=p,p=r-o,x>p){if(p=x-p,p>f&&Z.sane){e.msg="invalid distance too far back",Z.mode=a;break e}if(y=0,E=c,0===h){if(y+=d-p,p<v){v-=p;do{A[r++]=c[y++]}while(--p);y=r-x,E=A}}else if(h<p){if(y+=d+h-p,p-=h,p<v){v-=p;do{A[r++]=c[y++]}while(--p);if(y=0,h<v){p=h,v-=p;do{A[r++]=c[y++]}while(--p);y=r-x,E=A}}}else if(y+=h-p,p<v){v-=p;do{A[r++]=c[y++]}while(--p);y=r-x,E=A}for(;v>2;)A[r++]=E[y++],A[r++]=E[y++],A[r++]=E[y++],v-=3;v&&(A[r++]=E[y++],v>1&&(A[r++]=E[y++]))}else{y=r-x;do{A[r++]=A[y++],A[r++]=A[y++],A[r++]=A[y++],v-=3}while(v>2);v&&(A[r++]=A[y++],v>1&&(A[r++]=A[y++]))}break}}break}}while(i<n&&r<s);v=w>>3,i-=v,w-=v<<3,u&=(1<<w)-1,e.next_in=i,e.next_out=r,e.avail_in=i<n?n-i+5:5-(i-n),e.avail_out=r<s?s-r+257:257-(r-s),Z.hold=u,Z.bits=w};const o=15,s=new Uint16Array([3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258,0,0]),l=new Uint8Array([16,16,16,16,16,16,16,16,17,17,17,17,18,18,18,18,19,19,19,19,20,20,20,20,21,21,21,21,16,199,75]),d=new Uint16Array([1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577,0,0]),f=new Uint8Array([16,16,16,16,17,17,18,18,19,19,20,20,21,21,22,22,23,23,24,24,25,25,26,26,27,27,28,28,29,29,64,64]);var h=(e,t,i,n,a,r,h,c)=>{const u=c.bits;let w,b,m,k,_,g,p=0,v=0,x=0,y=0,E=0,R=0,A=0,Z=0,S=0,T=0,O=null;const U=new Uint16Array(16),D=new Uint16Array(16);let B,I,N,C=null;for(p=0;p<=o;p++)U[p]=0;for(v=0;v<n;v++)U[t[i+v]]++;for(E=u,y=o;y>=1&&0===U[y];y--);if(E>y&&(E=y),0===y)return a[r++]=20971520,a[r++]=20971520,c.bits=1,0;for(x=1;x<y&&0===U[x];x++);for(E<x&&(E=x),Z=1,p=1;p<=o;p++)if(Z<<=1,Z-=U[p],Z<0)return-1;if(Z>0&&(0===e||1!==y))return-1;for(D[1]=0,p=1;p<o;p++)D[p+1]=D[p]+U[p];for(v=0;v<n;v++)0!==t[i+v]&&(h[D[t[i+v]]++]=v);if(0===e?(O=C=h,g=20):1===e?(O=s,C=l,g=257):(O=d,C=f,g=0),T=0,v=0,p=x,_=r,R=E,A=0,m=-1,S=1<<E,k=S-1,1===e&&S>852||2===e&&S>592)return 1;for(;;){B=p-A,h[v]+1<g?(I=0,N=h[v]):h[v]>=g?(I=C[h[v]-g],N=O[h[v]-g]):(I=96,N=0),w=1<<p-A,b=1<<R,x=b;do{b-=w,a[_+(T>>A)+b]=B<<24|I<<16|N|0}while(0!==b);for(w=1<<p-1;T&w;)w>>=1;if(0!==w?(T&=w-1,T+=w):T=0,v++,0==--U[p]){if(p===y)break;p=t[i+h[v]]}if(p>E&&(T&k)!==m){for(0===A&&(A=E),_+=x,R=p-A,Z=1<<R;R+A<y&&(Z-=U[R+A],!(Z<=0));)R++,Z<<=1;if(S+=1<<R,1===e&&S>852||2===e&&S>592)return 1;m=T&k,a[m]=E<<24|R<<16|_-r|0}}return 0!==T&&(a[_+T]=p-A<<24|64<<16|0),c.bits=E,0},c={Z_NO_FLUSH:0,Z_PARTIAL_FLUSH:1,Z_SYNC_FLUSH:2,Z_FULL_FLUSH:3,Z_FINISH:4,Z_BLOCK:5,Z_TREES:6,Z_OK:0,Z_STREAM_END:1,Z_NEED_DICT:2,Z_ERRNO:-1,Z_STREAM_ERROR:-2,Z_DATA_ERROR:-3,Z_MEM_ERROR:-4,Z_BUF_ERROR:-5,Z_NO_COMPRESSION:0,Z_BEST_SPEED:1,Z_BEST_COMPRESSION:9,Z_DEFAULT_COMPRESSION:-1,Z_FILTERED:1,Z_HUFFMAN_ONLY:2,Z_RLE:3,Z_FIXED:4,Z_DEFAULT_STRATEGY:0,Z_BINARY:0,Z_TEXT:1,Z_UNKNOWN:2,Z_DEFLATED:8};const{Z_FINISH:u,Z_BLOCK:w,Z_TREES:b,Z_OK:m,Z_STREAM_END:k,Z_NEED_DICT:_,Z_STREAM_ERROR:g,Z_DATA_ERROR:p,Z_MEM_ERROR:v,Z_BUF_ERROR:x,Z_DEFLATED:y}=c,E=16180,R=16190,A=16191,Z=16192,S=16194,T=16199,O=16200,U=16206,D=16209,B=e=>(e>>>24&255)+(e>>>8&65280)+((65280&e)<<8)+((255&e)<<24);function I(){this.strm=null,this.mode=0,this.last=!1,this.wrap=0,this.havedict=!1,this.flags=0,this.dmax=0,this.check=0,this.total=0,this.head=null,this.wbits=0,this.wsize=0,this.whave=0,this.wnext=0,this.window=null,this.hold=0,this.bits=0,this.length=0,this.offset=0,this.extra=0,this.lencode=null,this.distcode=null,this.lenbits=0,this.distbits=0,this.ncode=0,this.nlen=0,this.ndist=0,this.have=0,this.next=null,this.lens=new Uint16Array(320),this.work=new Uint16Array(288),this.lendyn=null,this.distdyn=null,this.sane=0,this.back=0,this.was=0}const N=e=>{if(!e)return 1;const t=e.state;return!t||t.strm!==e||t.mode<E||t.mode>16211?1:0},C=e=>{if(N(e))return g;const t=e.state;return e.total_in=e.total_out=t.total=0,e.msg="",t.wrap&&(e.adler=1&t.wrap),t.mode=E,t.last=0,t.havedict=0,t.flags=-1,t.dmax=32768,t.head=null,t.hold=0,t.bits=0,t.lencode=t.lendyn=new Int32Array(852),t.distcode=t.distdyn=new Int32Array(592),t.sane=1,t.back=-1,m},F=e=>{if(N(e))return g;const t=e.state;return t.wsize=0,t.whave=0,t.wnext=0,C(e)},z=(e,t)=>{let i;if(N(e))return g;const n=e.state;return t<0?(i=0,t=-t):(i=5+(t>>4),t<48&&(t&=15)),t&&(t<8||t>15)?g:(null!==n.window&&n.wbits!==t&&(n.window=null),n.wrap=i,n.wbits=t,F(e))},L=(e,t)=>{if(!e)return g;const i=new I;e.state=i,i.strm=e,i.window=null,i.mode=E;const n=z(e,t);return n!==m&&(e.state=null),n};let M,H,j=!0;const K=e=>{if(j){M=new Int32Array(512),H=new Int32Array(32);let t=0;for(;t<144;)e.lens[t++]=8;for(;t<256;)e.lens[t++]=9;for(;t<280;)e.lens[t++]=7;for(;t<288;)e.lens[t++]=8;for(h(1,e.lens,0,288,M,0,e.work,{bits:9}),t=0;t<32;)e.lens[t++]=5;h(2,e.lens,0,32,H,0,e.work,{bits:5}),j=!1}e.lencode=M,e.lenbits=9,e.distcode=H,e.distbits=5},P=(e,t,i,n)=>{let a;const r=e.state;return null===r.window&&(r.window=new Uint8Array(1<<r.wbits)),0===r.wsize&&(r.wsize=1<<r.wbits,r.wnext=0,r.whave=0),n>=r.wsize?(r.window.set(t.subarray(i-r.wsize,i),0),r.wnext=0,r.whave=r.wsize):(a=r.wsize-r.wnext,a>n&&(a=n),r.window.set(t.subarray(i-n,i-n+a),r.wnext),(n-=a)?(r.window.set(t.subarray(i-n,i),0),r.wnext=n,r.whave=r.wsize):(r.wnext+=a,r.wnext===r.wsize&&(r.wnext=0),r.whave<r.wsize&&(r.whave+=a))),0};var Y={inflateReset:F,inflateReset2:z,inflateResetKeep:C,inflateInit:e=>L(e,15),inflateInit2:L,inflate:(e,i)=>{let a,o,s,l,d,f,c,I,C,F,z,L,M,H,j,Y,G,X,W,q,J,Q,V=0;const $=new Uint8Array(4);let ee,te;const ie=new Uint8Array([16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15]);if(N(e)||!e.output||!e.input&&0!==e.avail_in)return g;a=e.state,a.mode===A&&(a.mode=Z),d=e.next_out,s=e.output,c=e.avail_out,l=e.next_in,o=e.input,f=e.avail_in,I=a.hold,C=a.bits,F=f,z=c,Q=m;e:for(;;)switch(a.mode){case E:if(0===a.wrap){a.mode=Z;break}for(;C<16;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}if(2&a.wrap&&35615===I){0===a.wbits&&(a.wbits=15),a.check=0,$[0]=255&I,$[1]=I>>>8&255,a.check=n(a.check,$,2,0),I=0,C=0,a.mode=16181;break}if(a.head&&(a.head.done=!1),!(1&a.wrap)||(((255&I)<<8)+(I>>8))%31){e.msg="incorrect header check",a.mode=D;break}if((15&I)!==y){e.msg="unknown compression method",a.mode=D;break}if(I>>>=4,C-=4,J=8+(15&I),0===a.wbits&&(a.wbits=J),J>15||J>a.wbits){e.msg="invalid window size",a.mode=D;break}a.dmax=1<<a.wbits,a.flags=0,e.adler=a.check=1,a.mode=512&I?16189:A,I=0,C=0;break;case 16181:for(;C<16;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}if(a.flags=I,(255&a.flags)!==y){e.msg="unknown compression method",a.mode=D;break}if(57344&a.flags){e.msg="unknown header flags set",a.mode=D;break}a.head&&(a.head.text=I>>8&1),512&a.flags&&4&a.wrap&&($[0]=255&I,$[1]=I>>>8&255,a.check=n(a.check,$,2,0)),I=0,C=0,a.mode=16182;case 16182:for(;C<32;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}a.head&&(a.head.time=I),512&a.flags&&4&a.wrap&&($[0]=255&I,$[1]=I>>>8&255,$[2]=I>>>16&255,$[3]=I>>>24&255,a.check=n(a.check,$,4,0)),I=0,C=0,a.mode=16183;case 16183:for(;C<16;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}a.head&&(a.head.xflags=255&I,a.head.os=I>>8),512&a.flags&&4&a.wrap&&($[0]=255&I,$[1]=I>>>8&255,a.check=n(a.check,$,2,0)),I=0,C=0,a.mode=16184;case 16184:if(1024&a.flags){for(;C<16;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}a.length=I,a.head&&(a.head.extra_len=I),512&a.flags&&4&a.wrap&&($[0]=255&I,$[1]=I>>>8&255,a.check=n(a.check,$,2,0)),I=0,C=0}else a.head&&(a.head.extra=null);a.mode=16185;case 16185:if(1024&a.flags&&(L=a.length,L>f&&(L=f),L&&(a.head&&(J=a.head.extra_len-a.length,a.head.extra||(a.head.extra=new Uint8Array(a.head.extra_len)),a.head.extra.set(o.subarray(l,l+L),J)),512&a.flags&&4&a.wrap&&(a.check=n(a.check,o,L,l)),f-=L,l+=L,a.length-=L),a.length))break e;a.length=0,a.mode=16186;case 16186:if(2048&a.flags){if(0===f)break e;L=0;do{J=o[l+L++],a.head&&J&&a.length<65536&&(a.head.name+=String.fromCharCode(J))}while(J&&L<f);if(512&a.flags&&4&a.wrap&&(a.check=n(a.check,o,L,l)),f-=L,l+=L,J)break e}else a.head&&(a.head.name=null);a.length=0,a.mode=16187;case 16187:if(4096&a.flags){if(0===f)break e;L=0;do{J=o[l+L++],a.head&&J&&a.length<65536&&(a.head.comment+=String.fromCharCode(J))}while(J&&L<f);if(512&a.flags&&4&a.wrap&&(a.check=n(a.check,o,L,l)),f-=L,l+=L,J)break e}else a.head&&(a.head.comment=null);a.mode=16188;case 16188:if(512&a.flags){for(;C<16;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}if(4&a.wrap&&I!==(65535&a.check)){e.msg="header crc mismatch",a.mode=D;break}I=0,C=0}a.head&&(a.head.hcrc=a.flags>>9&1,a.head.done=!0),e.adler=a.check=0,a.mode=A;break;case 16189:for(;C<32;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}e.adler=a.check=B(I),I=0,C=0,a.mode=R;case R:if(0===a.havedict)return e.next_out=d,e.avail_out=c,e.next_in=l,e.avail_in=f,a.hold=I,a.bits=C,_;e.adler=a.check=1,a.mode=A;case A:if(i===w||i===b)break e;case Z:if(a.last){I>>>=7&C,C-=7&C,a.mode=U;break}for(;C<3;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}switch(a.last=1&I,I>>>=1,C-=1,3&I){case 0:a.mode=16193;break;case 1:if(K(a),a.mode=T,i===b){I>>>=2,C-=2;break e}break;case 2:a.mode=16196;break;case 3:e.msg="invalid block type",a.mode=D}I>>>=2,C-=2;break;case 16193:for(I>>>=7&C,C-=7&C;C<32;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}if((65535&I)!=(I>>>16^65535)){e.msg="invalid stored block lengths",a.mode=D;break}if(a.length=65535&I,I=0,C=0,a.mode=S,i===b)break e;case S:a.mode=16195;case 16195:if(L=a.length,L){if(L>f&&(L=f),L>c&&(L=c),0===L)break e;s.set(o.subarray(l,l+L),d),f-=L,l+=L,c-=L,d+=L,a.length-=L;break}a.mode=A;break;case 16196:for(;C<14;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}if(a.nlen=257+(31&I),I>>>=5,C-=5,a.ndist=1+(31&I),I>>>=5,C-=5,a.ncode=4+(15&I),I>>>=4,C-=4,a.nlen>286||a.ndist>30){e.msg="too many length or distance symbols",a.mode=D;break}a.have=0,a.mode=16197;case 16197:for(;a.have<a.ncode;){for(;C<3;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}a.lens[ie[a.have++]]=7&I,I>>>=3,C-=3}for(;a.have<19;)a.lens[ie[a.have++]]=0;if(a.lencode=a.lendyn,a.lenbits=7,ee={bits:a.lenbits},Q=h(0,a.lens,0,19,a.lencode,0,a.work,ee),a.lenbits=ee.bits,Q){e.msg="invalid code lengths set",a.mode=D;break}a.have=0,a.mode=16198;case 16198:for(;a.have<a.nlen+a.ndist;){for(;V=a.lencode[I&(1<<a.lenbits)-1],j=V>>>24,Y=V>>>16&255,G=65535&V,!(j<=C);){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}if(G<16)I>>>=j,C-=j,a.lens[a.have++]=G;else{if(16===G){for(te=j+2;C<te;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}if(I>>>=j,C-=j,0===a.have){e.msg="invalid bit length repeat",a.mode=D;break}J=a.lens[a.have-1],L=3+(3&I),I>>>=2,C-=2}else if(17===G){for(te=j+3;C<te;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}I>>>=j,C-=j,J=0,L=3+(7&I),I>>>=3,C-=3}else{for(te=j+7;C<te;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}I>>>=j,C-=j,J=0,L=11+(127&I),I>>>=7,C-=7}if(a.have+L>a.nlen+a.ndist){e.msg="invalid bit length repeat",a.mode=D;break}for(;L--;)a.lens[a.have++]=J}}if(a.mode===D)break;if(0===a.lens[256]){e.msg="invalid code -- missing end-of-block",a.mode=D;break}if(a.lenbits=9,ee={bits:a.lenbits},Q=h(1,a.lens,0,a.nlen,a.lencode,0,a.work,ee),a.lenbits=ee.bits,Q){e.msg="invalid literal/lengths set",a.mode=D;break}if(a.distbits=6,a.distcode=a.distdyn,ee={bits:a.distbits},Q=h(2,a.lens,a.nlen,a.ndist,a.distcode,0,a.work,ee),a.distbits=ee.bits,Q){e.msg="invalid distances set",a.mode=D;break}if(a.mode=T,i===b)break e;case T:a.mode=O;case O:if(f>=6&&c>=258){e.next_out=d,e.avail_out=c,e.next_in=l,e.avail_in=f,a.hold=I,a.bits=C,r(e,z),d=e.next_out,s=e.output,c=e.avail_out,l=e.next_in,o=e.input,f=e.avail_in,I=a.hold,C=a.bits,a.mode===A&&(a.back=-1);break}for(a.back=0;V=a.lencode[I&(1<<a.lenbits)-1],j=V>>>24,Y=V>>>16&255,G=65535&V,!(j<=C);){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}if(Y&&0==(240&Y)){for(X=j,W=Y,q=G;V=a.lencode[q+((I&(1<<X+W)-1)>>X)],j=V>>>24,Y=V>>>16&255,G=65535&V,!(X+j<=C);){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}I>>>=X,C-=X,a.back+=X}if(I>>>=j,C-=j,a.back+=j,a.length=G,0===Y){a.mode=16205;break}if(32&Y){a.back=-1,a.mode=A;break}if(64&Y){e.msg="invalid literal/length code",a.mode=D;break}a.extra=15&Y,a.mode=16201;case 16201:if(a.extra){for(te=a.extra;C<te;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}a.length+=I&(1<<a.extra)-1,I>>>=a.extra,C-=a.extra,a.back+=a.extra}a.was=a.length,a.mode=16202;case 16202:for(;V=a.distcode[I&(1<<a.distbits)-1],j=V>>>24,Y=V>>>16&255,G=65535&V,!(j<=C);){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}if(0==(240&Y)){for(X=j,W=Y,q=G;V=a.distcode[q+((I&(1<<X+W)-1)>>X)],j=V>>>24,Y=V>>>16&255,G=65535&V,!(X+j<=C);){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}I>>>=X,C-=X,a.back+=X}if(I>>>=j,C-=j,a.back+=j,64&Y){e.msg="invalid distance code",a.mode=D;break}a.offset=G,a.extra=15&Y,a.mode=16203;case 16203:if(a.extra){for(te=a.extra;C<te;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}a.offset+=I&(1<<a.extra)-1,I>>>=a.extra,C-=a.extra,a.back+=a.extra}if(a.offset>a.dmax){e.msg="invalid distance too far back",a.mode=D;break}a.mode=16204;case 16204:if(0===c)break e;if(L=z-c,a.offset>L){if(L=a.offset-L,L>a.whave&&a.sane){e.msg="invalid distance too far back",a.mode=D;break}L>a.wnext?(L-=a.wnext,M=a.wsize-L):M=a.wnext-L,L>a.length&&(L=a.length),H=a.window}else H=s,M=d-a.offset,L=a.length;L>c&&(L=c),c-=L,a.length-=L;do{s[d++]=H[M++]}while(--L);0===a.length&&(a.mode=O);break;case 16205:if(0===c)break e;s[d++]=a.length,c--,a.mode=O;break;case U:if(a.wrap){for(;C<32;){if(0===f)break e;f--,I|=o[l++]<<C,C+=8}if(z-=c,e.total_out+=z,a.total+=z,4&a.wrap&&z&&(e.adler=a.check=a.flags?n(a.check,s,z,d-z):t(a.check,s,z,d-z)),z=c,4&a.wrap&&(a.flags?I:B(I))!==a.check){e.msg="incorrect data check",a.mode=D;break}I=0,C=0}a.mode=16207;case 16207:if(a.wrap&&a.flags){for(;C<32;){if(0===f)break e;f--,I+=o[l++]<<C,C+=8}if(4&a.wrap&&I!==(4294967295&a.total)){e.msg="incorrect length check",a.mode=D;break}I=0,C=0}a.mode=16208;case 16208:Q=k;break e;case D:Q=p;break e;case 16210:return v;default:return g}return e.next_out=d,e.avail_out=c,e.next_in=l,e.avail_in=f,a.hold=I,a.bits=C,(a.wsize||z!==e.avail_out&&a.mode<D&&(a.mode<U||i!==u))&&P(e,e.output,e.next_out,z-e.avail_out),F-=e.avail_in,z-=e.avail_out,e.total_in+=F,e.total_out+=z,a.total+=z,4&a.wrap&&z&&(e.adler=a.check=a.flags?n(a.check,s,z,e.next_out-z):t(a.check,s,z,e.next_out-z)),e.data_type=a.bits+(a.last?64:0)+(a.mode===A?128:0)+(a.mode===T||a.mode===S?256:0),(0===F&&0===z||i===u)&&Q===m&&(Q=x),Q},inflateEnd:e=>{if(N(e))return g;let t=e.state;return t.window&&(t.window=null),e.state=null,m},inflateGetHeader:(e,t)=>{if(N(e))return g;const i=e.state;return 0==(2&i.wrap)?g:(i.head=t,t.done=!1,m)},inflateSetDictionary:(e,i)=>{const n=i.length;let a,r,o;return N(e)?g:(a=e.state,0!==a.wrap&&a.mode!==R?g:a.mode===R&&(r=1,r=t(r,i,n,0),r!==a.check)?p:(o=P(e,i,n,n),o?(a.mode=16210,v):(a.havedict=1,m)))},inflateInfo:"pako inflate (from Nodeca project)"};const G=(e,t)=>Object.prototype.hasOwnProperty.call(e,t);var X=function(e){const t=Array.prototype.slice.call(arguments,1);for(;t.length;){const i=t.shift();if(i){if("object"!=typeof i)throw new TypeError(i+"must be non-object");for(const t in i)G(i,t)&&(e[t]=i[t])}}return e},W=e=>{let t=0;for(let i=0,n=e.length;i<n;i++)t+=e[i].length;const i=new Uint8Array(t);for(let t=0,n=0,a=e.length;t<a;t++){let a=e[t];i.set(a,n),n+=a.length}return i};let q=!0;try{String.fromCharCode.apply(null,new Uint8Array(1))}catch(e){q=!1}const J=new Uint8Array(256);for(let e=0;e<256;e++)J[e]=e>=252?6:e>=248?5:e>=240?4:e>=224?3:e>=192?2:1;J[254]=J[255]=1;var Q=e=>{if("function"==typeof TextEncoder&&TextEncoder.prototype.encode)return(new TextEncoder).encode(e);let t,i,n,a,r,o=e.length,s=0;for(a=0;a<o;a++)i=e.charCodeAt(a),55296==(64512&i)&&a+1<o&&(n=e.charCodeAt(a+1),56320==(64512&n)&&(i=65536+(i-55296<<10)+(n-56320),a++)),s+=i<128?1:i<2048?2:i<65536?3:4;for(t=new Uint8Array(s),r=0,a=0;r<s;a++)i=e.charCodeAt(a),55296==(64512&i)&&a+1<o&&(n=e.charCodeAt(a+1),56320==(64512&n)&&(i=65536+(i-55296<<10)+(n-56320),a++)),i<128?t[r++]=i:i<2048?(t[r++]=192|i>>>6,t[r++]=128|63&i):i<65536?(t[r++]=224|i>>>12,t[r++]=128|i>>>6&63,t[r++]=128|63&i):(t[r++]=240|i>>>18,t[r++]=128|i>>>12&63,t[r++]=128|i>>>6&63,t[r++]=128|63&i);return t},V=(e,t)=>{const i=t||e.length;if("function"==typeof TextDecoder&&TextDecoder.prototype.decode)return(new TextDecoder).decode(e.subarray(0,t));let n,a;const r=new Array(2*i);for(a=0,n=0;n<i;){let t=e[n++];if(t<128){r[a++]=t;continue}let o=J[t];if(o>4)r[a++]=65533,n+=o-1;else{for(t&=2===o?31:3===o?15:7;o>1&&n<i;)t=t<<6|63&e[n++],o--;o>1?r[a++]=65533:t<65536?r[a++]=t:(t-=65536,r[a++]=55296|t>>10&1023,r[a++]=56320|1023&t)}}return((e,t)=>{if(t<65534&&e.subarray&&q)return String.fromCharCode.apply(null,e.length===t?e:e.subarray(0,t));let i="";for(let n=0;n<t;n++)i+=String.fromCharCode(e[n]);return i})(r,a)},$=(e,t)=>{(t=t||e.length)>e.length&&(t=e.length);let i=t-1;for(;i>=0&&128==(192&e[i]);)i--;return i<0||0===i?t:i+J[e[i]]>t?i:t},ee={2:"need dictionary",1:"stream end",0:"","-1":"file error","-2":"stream error","-3":"data error","-4":"insufficient memory","-5":"buffer error","-6":"incompatible version"};var te=function(){this.input=null,this.next_in=0,this.avail_in=0,this.total_in=0,this.output=null,this.next_out=0,this.avail_out=0,this.total_out=0,this.msg="",this.state=null,this.data_type=2,this.adler=0};var ie=function(){this.text=0,this.time=0,this.xflags=0,this.os=0,this.extra=null,this.extra_len=0,this.name="",this.comment="",this.hcrc=0,this.done=!1};const ne=Object.prototype.toString,{Z_NO_FLUSH:ae,Z_FINISH:re,Z_OK:oe,Z_STREAM_END:se,Z_NEED_DICT:le,Z_STREAM_ERROR:de,Z_DATA_ERROR:fe,Z_MEM_ERROR:he,Z_BUF_ERROR:ce}=c,ue={chunkSize:65536,windowBits:15,to:""};function we(e){this.options=X({},ue,e||{});const t=this.options;t.raw&&t.windowBits>=0&&t.windowBits<16&&(t.windowBits=-t.windowBits,0===t.windowBits&&(t.windowBits=-15)),!(t.windowBits>=0&&t.windowBits<16)||e&&e.windowBits||(t.windowBits+=32),t.windowBits>15&&t.windowBits<48&&0==(15&t.windowBits)&&(t.windowBits|=15),this.err=0,this.msg="",this.ended=!1,this.chunks=[],this.strm=new te,this.strm.avail_out=0;let i=Y.inflateInit2(this.strm,t.windowBits);if(i!==oe)throw new Error(ee[i]);if(this.header=new ie,Y.inflateGetHeader(this.strm,this.header),t.dictionary&&("string"==typeof t.dictionary?t.dictionary=Q(t.dictionary):"[object ArrayBuffer]"===ne.call(t.dictionary)&&(t.dictionary=new Uint8Array(t.dictionary)),t.raw&&(i=Y.inflateSetDictionary(this.strm,t.dictionary),i!==oe)))throw new Error(ee[i])}function be(e,t){const i=new we(t);if(i.push(e,!0),i.err)throw i.msg||ee[i.err];return i.result}we.prototype.push=function(e,t){const i=this.strm,n=this.options.chunkSize,a=this.options.dictionary;let r,o,s;if(this.ended)return!1;for(o=t===~~t?t:!0===t?re:ae,"[object ArrayBuffer]"===ne.call(e)?i.input=new Uint8Array(e):i.input=e,i.next_in=0,i.avail_in=i.input.length;;){for(0===i.avail_out&&(i.output=new Uint8Array(n),i.next_out=0,i.avail_out=n),r=Y.inflate(i,o),r===le&&a&&(r=Y.inflateSetDictionary(i,a),r===oe?r=Y.inflate(i,o):r===fe&&(r=le));i.avail_in>0&&r===se&&2&i.state.wrap&&0!==i.state.flags&&0!==i.input[i.next_in];)Y.inflateReset(i),r=Y.inflate(i,o);switch(r){case de:case fe:case le:case he:return this.onEnd(r),this.ended=!0,!1}if(s=i.avail_out,i.next_out&&(0===i.avail_out||r===se||o>0))if("string"===this.options.to){let e=$(i.output,i.next_out),t=i.next_out-e,a=V(i.output,e);i.next_out=t,i.avail_out=n-t,t&&i.output.set(i.output.subarray(e,e+t),0),this.onData(a)}else this.onData(i.output.length===i.next_out?i.output:i.output.subarray(0,i.next_out)),i.avail_out=0,i.next_out=0;if(r!==oe&&r!==ce||0!==s){if(r===se)return r=Y.inflateEnd(this.strm),this.onEnd(r),this.ended=!0,!0;if(0===i.avail_in){if(o===re)return r=Y.inflateEnd(this.strm),this.onEnd(r===oe?ce:r),this.ended=!0,!1;break}}}return!0},we.prototype.onData=function(e){this.chunks.push(e)},we.prototype.onEnd=function(e){e===oe&&("string"===this.options.to?this.result=this.chunks.join(""):this.result=W(this.chunks)),this.chunks=[],this.err=e,this.msg=this.strm.msg};var me=we,ke=be,_e=function(e,t){return(t=t||{}).raw=!0,be(e,t)},ge=be,pe=c,ve={Inflate:me,inflate:ke,inflateRaw:_e,ungzip:ge,constants:pe};e.Inflate=me,e.constants=pe,e.default=ve,e.inflate=ke,e.inflateRaw=_e,e.ungzip=ge,Object.defineProperty(e,"__esModule",{value:!0})}));
return module.exports;
})();
// END VENDORED GZIP
// BEGIN VENDORED SORT SIMD
modules["sort-simd"] = (() => {
const module = {exports: {}};
const SortSimdModule = (() => {
// Generated by tools/build/build-wasm-sort.py from src/wasm-sort/src/lib.rs.
// Offline self-contained WebAssembly SIMD128 depth-sorting kernels with JS fallback.
const SORT_SIMD_WASM_B64 = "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";
const SORT_SIMD_WASM_BYTES = 6784;
const SORT_SIMD_WASM_SHA256 = "8fe2b8dd31a3637bfe205612b7f8fed7e6892406515f5cc38f5eb040ce3bc311";

function decodeBase64(b64) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function align16(n) {
  return (n + 15) & ~15;
}

function wrapInstance(instance) {
  const ex = instance.exports;
  const mem = ex.memory;
  let cachedBuf = mem.buffer;
  let u32 = new Uint32Array(cachedBuf);
  let f32 = new Float32Array(cachedBuf);

  function syncViews() {
    if (mem.buffer !== cachedBuf) {
      cachedBuf = mem.buffer;
      u32 = new Uint32Array(cachedBuf);
      f32 = new Float32Array(cachedBuf);
    }
  }

  let cachedXyzIds = null;
  let cachedXyzPos = null;
  let cachedXyzCount = 0;
  let cachedXyzBase = 0;

  function sortBuckets4096Xyz(ids, positions, count, cameraBack, outOrder) {
    if (count <= 0) return outOrder ? outOrder.subarray(0, 0) : new Uint32Array(0);
    const idsBytes = align16(count * 4);
    const posBytes = align16(count * 12);
    const outBytes = align16(count * 4);
    const scratchBytes = align16(count * 4) + align16(count * 2);
    const base = ex.ensure_scratch(idsBytes + posBytes + outBytes + scratchBytes);
    if (!base) return null;
    syncViews();

    const idsPtr = base;
    const posPtr = idsPtr + idsBytes;
    const outPtr = posPtr + posBytes;
    const scratchPtr = outPtr + outBytes;

    // Skip copying ids + positions when repeatedly sorting the same resident slot.
    if (cachedXyzIds !== ids || cachedXyzPos !== positions || cachedXyzCount !== count || cachedXyzBase !== base) {
      u32.set(ids.length === count ? ids : ids.subarray(0, count), idsPtr >>> 2);
      f32.set(positions.length === count * 3 ? positions : positions.subarray(0, count * 3), posPtr >>> 2);
      cachedXyzIds = ids;
      cachedXyzPos = positions;
      cachedXyzCount = count;
      cachedXyzBase = base;
    }

    const nbx = -(cameraBack?.[0] ?? 0);
    const nby = -(cameraBack?.[1] ?? 0);
    const nbz = -(cameraBack?.[2] ?? 1);
    const rc = ex.sort_buckets_4096_xyz(idsPtr, posPtr, count, nbx, nby, nbz, outPtr, scratchPtr);
    if (!rc) return ids.slice(0, count);

    const result = outOrder && outOrder.length >= count ? outOrder.subarray(0, count) : new Uint32Array(count);
    result.set(u32.subarray(outPtr >>> 2, (outPtr >>> 2) + count));
    return result;
  }

  function invalidateXyzCache() {
    cachedXyzIds = null;
    cachedXyzPos = null;
    cachedXyzCount = 0;
    cachedXyzBase = 0;
  }

  function sortRadixF32(ids, depths, count) {
    if (count <= 0) return { ids: new Uint32Array(0), depths: new Float32Array(0) };
    invalidateXyzCache();
    const stride = align16(count * 4);
    const total = stride * 7; // ids, depths, outIds, outDepths, keys, a, b
    const base = ex.ensure_scratch(total);
    if (!base) return null;
    syncViews();

    const idsPtr = base;
    const depthsPtr = idsPtr + stride;
    const outIdsPtr = depthsPtr + stride;
    const outDepthsPtr = outIdsPtr + stride;
    const scratchPtr = outDepthsPtr + stride;

    u32.set(ids.length === count ? ids : ids.subarray(0, count), idsPtr >>> 2);
    f32.set(depths.length === count ? depths : depths.subarray(0, count), depthsPtr >>> 2);

    const rc = ex.sort_radix_f32(idsPtr, depthsPtr, count, outIdsPtr, outDepthsPtr, scratchPtr);
    if (!rc) return null;

    const outIds = new Uint32Array(count);
    const outDepths = new Float32Array(count);
    outIds.set(u32.subarray(outIdsPtr >>> 2, (outIdsPtr >>> 2) + count));
    outDepths.set(f32.subarray(outDepthsPtr >>> 2, (outDepthsPtr >>> 2) + count));
    return { ids: outIds, depths: outDepths };
  }

  function allocStaticPositions(positionFloat32) {
    invalidateXyzCache();
    const bytes = positionFloat32.byteLength;
    const ptr = ex.alloc_static(bytes);
    if (!ptr) return 0;
    syncViews();
    f32.set(positionFloat32, ptr >>> 2);
    return ptr;
  }

  function resetStatic() {
    invalidateXyzCache();
    ex.reset_static();
  }

  function sortStaticPoses(posesMeta, poseCount, totalCount, bucketsOut, rangeOut, handPos, handCount) {
    if (totalCount <= 0 || poseCount <= 0) return null;
    invalidateXyzCache();
    const metaBytes = align16(poseCount * 32);
    const handBytes = handCount > 0 ? align16(handCount * 16) : 0;
    const sortedBytes = align16(totalCount * 8);
    const bucketsBytes = 4096 * 4;
    const rangeBytes = 16;
    const scratchBytes = align16(totalCount * 4) + align16(totalCount * 2);
    const base = ex.ensure_scratch(metaBytes + handBytes + sortedBytes + bucketsBytes + rangeBytes + scratchBytes);
    if (!base) return null;
    syncViews();

    const metaPtr = base;
    const handPtr = metaPtr + metaBytes;
    const sortedPtr = handPtr + handBytes;
    const bucketsPtr = sortedPtr + sortedBytes;
    const rangePtr = bucketsPtr + bucketsBytes;
    const scratchPtr = rangePtr + rangeBytes;

    if (handCount > 0 && handPos) {
      f32.set(handPos.subarray(0, handCount * 4), handPtr >>> 2);
      // Last pose entry is the hand; patch its pos_ptr in meta.
      posesMeta[(poseCount - 1) * 8] = handPtr;
    }
    u32.set(posesMeta.subarray(0, poseCount * 8), metaPtr >>> 2);

    const rc = ex.sort_static_poses_xyzw(metaPtr, poseCount, totalCount, sortedPtr, bucketsPtr, rangePtr, scratchPtr);
    if (!rc) return null;

    bucketsOut.set(u32.subarray(bucketsPtr >>> 2, (bucketsPtr >>> 2) + 4096));
    rangeOut[0] = f32[rangePtr >>> 2];
    rangeOut[1] = f32[(rangePtr >>> 2) + 1];
    // Return direct zero-copy view into WASM linear memory for gl.bufferSubData!
    return u32.subarray(sortedPtr >>> 2, (sortedPtr >>> 2) + totalCount * 2);
  }

  return {
    simd: true,
    wasmBytes: SORT_SIMD_WASM_BYTES,
    sortBuckets4096Xyz,
    sortRadixF32,
    allocStaticPositions,
    resetStatic,
    sortStaticPoses,
  };
}

let sharedModule = null;
let syncFailed = false;

function createSortSimdSync() {
  if (syncFailed || typeof WebAssembly === 'undefined') return null;
  try {
    if (!sharedModule) {
      sharedModule = new WebAssembly.Module(decodeBase64(SORT_SIMD_WASM_B64));
    }
    return wrapInstance(new WebAssembly.Instance(sharedModule));
  } catch {
    syncFailed = true;
    return null;
  }
}

async function createSortSimdAsync() {
  if (typeof WebAssembly === 'undefined') return null;
  try {
    if (!sharedModule) {
      sharedModule = await WebAssembly.compile(decodeBase64(SORT_SIMD_WASM_B64));
    }
    const inst = await WebAssembly.instantiate(sharedModule);
    return wrapInstance(inst);
  } catch {
    return null;
  }
}

return { createSortSimdSync, createSortSimdAsync, SORT_SIMD_WASM_BYTES, SORT_SIMD_WASM_SHA256 };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = SortSimdModule;
return module.exports;
})();
// END VENDORED SORT SIMD
// BEGIN FTC CALIBRATION
modules['calibration'] = (() => {
const MAX_FILE=256*1048576,MAX_RAW=512*1048576;
const channels={means:3,scales:3,velocity_model:3,times:1,durations:1,opacities:1,sh_0:3,quats:4,marginal_gates:1};
const require=(ok,message)=>{if(!ok)throw new Error(message);};
const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const dot=(a,b)=>a.reduce((v,x,k)=>v+x*b[k],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=v=>{const n=Math.hypot(...v);return n>1e-8&&Number.isFinite(n)?v.map(x=>x/n):null;};
const vector=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
function validateFtcHeader(header){
 require(header?.version===1&&header.codec==='ftc1-chunk-gzip','暂不支持这个 FTC 版本或编码。');
 require(integer(header.count,1,1000000)&&header.chunk===256,'每段最多支持 100 万点，量化分块须为 256。');
 require(integer(header.shDegree,0,3),'FTC 光照阶数不受支持。');
 require(header.maxDurationInf===true||Number.isFinite(header.maxDuration)&&header.maxDuration>0,'FTC 时间参数无效。');
 require(Array.isArray(header.blocks)&&header.blocks.length>=9&&header.blocks.length<=10,'FTC 数据字段不完整。');
 const sizes={...channels,sh_n:3*((header.shDegree+1)**2-1)},seen=new Set();let rawBytes=0,payloadBytes=0;
 for(const b of header.blocks){
  require(b&&Object.hasOwn(sizes,b.name)&&!seen.has(b.name),'FTC 存在未知或重复的数据字段。');seen.add(b.name);
  const c=sizes[b.name];require(c>0&&b.channels===c,'FTC 通道数量无效。');let expected;
  if(b.kind==='chunk'){
   require(Array.isArray(b.bits)&&b.bits.length===c&&b.bits.every(n=>integer(n,1,16)),'FTC 量化位数无效。');
   expected=Math.ceil(header.count/256)*c*4+Math.ceil(header.count*b.bits.reduce((a,n)=>a+n,0)/8);
   const spaces=b.name==='opacities'?[undefined,null,'sigmoid']:b.name==='marginal_gates'?[undefined,null,'gate']:b.name==='sh_0'?[undefined,null,'rgb']:[undefined,null];
   require(spaces.includes(b.space),'FTC 数值空间不受支持。');
  }else if(b.kind==='quat'&&b.name==='quats'&&(b.codeBits??10)===10)expected=header.count*4;
  else if(b.kind==='f16'&&b.name==='sh_n')expected=header.count*c*2;
  else throw new Error('FTC 数据块编码不受支持。');
  require(integer(b.rawBytes,1,MAX_RAW)&&b.rawBytes===expected&&integer(b.compressedBytes,1,MAX_FILE),'FTC 数据长度与点数不匹配。');
  rawBytes+=b.rawBytes;payloadBytes+=b.compressedBytes;
 }
 require(Object.keys(channels).every(n=>seen.has(n))&&(header.shDegree===0||seen.has('sh_n')),'FTC 缺少必要字段。');
 require(rawBytes<=MAX_RAW,'FTC 单段解码数据超过 512 MiB。');
 return {rawBytes,payloadBytes};
}
function estimateFtcBasis(header){
 const camera=header.camera||{};
 let back=vector(camera.position)&&vector(camera.target)?unit(camera.position.map((v,k)=>v-camera.target[k])):null;
 back ||= [0,0,1];let up=vector(camera.up)?unit(camera.up):null;
 if(!up){
  const right=unit(cross(Math.abs(back[1])<.99?[0,1,0]:[0,0,1],back)),base=cross(back,right);
  const roll=(Number.isFinite(camera.roll)?camera.roll:0)*Math.PI/180;
  const tilted=base.map((v,k)=>v*Math.cos(roll)+right[k]*Math.sin(roll));
  const axis=tilted.reduce((best,v,k)=>Math.abs(v)>Math.abs(tilted[best])?k:best,0);
  up=tilted.map((v,k)=>k===axis?(v<0?-1:1):0);
 }
 let front=unit(back.map((v,k)=>v-dot(back,up)*up[k]));
 front ||= unit(cross(Math.abs(up[0])<.9?[1,0,0]:[0,0,1],up));
 return {sourceRight:unit(cross(up,front)),sourceUp:up,sourceFront:front};
}
async function inspectLocalFtc(file,onProgress=()=>{}){
 require(file&&integer(file.size,9,MAX_FILE),'请选择不超过 256 MiB 的 FTC 文件。');
 async function read(start,end){
  require(end-start>=8,'FTC 分段头部被截断。');
  const prefix=await file.slice(start,start+8).arrayBuffer(),view=new DataView(prefix);
  require(prefix.byteLength===8&&view.getUint32(0,true)===0x31435446,'文件不是 FTC1，或分段头已损坏。');
  const size=view.getUint32(4,true);
  require(integer(size,4,1048576)&&size%4===0&&start+8+size<=end,'FTC 文件头长度无效。');
  const header=JSON.parse(new TextDecoder().decode(await file.slice(start+8,start+8+size).arrayBuffer()));
  return {header,base:start+8+size,...validateFtcHeader(header)};
 }
 const first=await read(0,file.size),timeline=first.header.sequence;
 require(timeline?.version===1&&Array.isArray(timeline.segments)&&timeline.segments.length>=2&&timeline.segments.length<=64,'目前只支持带分段时间轴的 FTC1 文件。');
 const segments=[];let nextByte=0,nextTime=0,totalRaw=0,totalPoints=0;
 for(const [i,s] of timeline.segments.entries()){
  require(s&&integer(s.offset,0,file.size)&&s.offset===nextByte&&integer(s.length,1,file.size)&&first.base+s.offset+s.length<=file.size,'FTC 分段越界或文件被截断。');
  require(Number.isFinite(s.start)&&Math.abs(s.start-nextTime)<=1e-6&&Number.isFinite(s.duration)&&s.duration>0&&s.duration<=3600,'FTC 时间轴不连续或时长无效。');
  const byteStart=i===0?0:first.base+s.offset,byteEnd=first.base+s.offset+s.length;
  const part=i===0?first:await read(byteStart,byteEnd);
  require((i===0||!part.header.sequence)&&part.base+part.payloadBytes===byteEnd,'FTC 分段长度与压缩数据不匹配。');
  totalRaw+=part.rawBytes;totalPoints+=part.header.count;
  require(totalRaw<=MAX_RAW&&totalPoints<=2000000,'FTC 解码后过大，最多支持 512 MiB、200 万点。');
  segments.push({byteStart,byteEnd,start:s.start,duration:s.duration});
  nextByte+=s.length;nextTime=s.start+s.duration;onProgress(i+1,timeline.segments.length);
 }
 require(first.base+nextByte===file.size&&Number.isFinite(timeline.duration)&&Math.abs(timeline.duration-nextTime)<=1e-6,'FTC 文件尾部或总时长无效。');
 return {sequence:{segments,duration:nextTime},basis:estimateFtcBasis(first.header),totalPoints,fileSize:file.size};
}
async function sampleFtcCalibration(model,duration,basis){
 const frames=[],axes=[basis.sourceRight,basis.sourceUp,basis.sourceFront],stride=Math.max(1,Math.ceil(model.count/8192)),p=model.points;
 for(const time of [duration*.2,duration*.5,duration*.8]){
  const values=[[],[],[]];
  for(let i=0;i<model.count;i+=stride){
   const d=i*10,dt=time-p[d+6],sigma=p[d+7],pulse=sigma>0?Math.exp(-.5*(dt/sigma)**2):(dt===0?1:0);
   if(p[d+8]*(p[d+9]+(1-p[d+9])*pulse)<.15)continue;
   const position=[p[d]+p[d+3]*dt,p[d+1]+p[d+4]*dt,p[d+2]+p[d+5]*dt];
   require(position.every(Number.isFinite),'FTC 采样点包含无效数值。');
   for(let k=0;k<3;k++)values[k].push(dot(position,axes[k]));
  }
  require(values[0].length>0,'没有采样到可见内容，无法放置这个模型。');
  frames.push(values.map(v=>{v.sort((a,b)=>a-b);return [.005,.5,.995].map(q=>v[Math.floor((v.length-1)*q)]);}));
  await new Promise(resolve=>setTimeout(resolve,0));
 }
 return frames;
}
function finishFtcCalibration(frames,basis){
 require(frames.length>0,'尚未取得模型采样数据。');
 const median=v=>v.sort((a,b)=>a-b)[Math.floor(v.length/2)];
 const center=[median(frames.map(f=>f[0][1])),median(frames.map(f=>f[1][0])),median(frames.map(f=>f[2][1]))];
 const measured=Math.max(...frames.map(f=>f[1][2]))-center[1];
 const span=Math.max(...frames.flatMap(f=>f.map(axis=>axis[2]-axis[0])));
 // A guessed up axis can be wrong. Normalize against the largest visible
 // extent as well, so a nearly flat guessed height cannot magnify the model.
 const height=Math.max(measured,span)>1e-6?Math.max(measured,span):1;
 require(Number.isFinite(height),'模型展示高度无效。');
 const axes=[basis.sourceRight,basis.sourceUp,basis.sourceFront];
 return {pivot:[0,1,2].map(k=>axes.reduce((sum,axis,j)=>sum+axis[k]*center[j],0)),referenceHeight:height,calibrationEstimated:measured<=1e-6};
}
return {validateFtcHeader,estimateFtcBasis,inspectLocalFtc,sampleFtcCalibration,finishFtcCalibration};
})();
// END FTC CALIBRATION
modules["decompress"] = (() => {
// Browser decode for FTZ1 (gzip+shuffle) and FTC1 (chunk-quant+gzip).
// No WASM / CUDA. The worker can pack FTC fields without an FTP2 copy.

const FTZ = [70, 84, 90, 49]; // FTZ1
const FTC = [70, 84, 67, 49]; // FTC1
const FTP = [70, 84, 80, 50]; // FTP2
const CHUNK = 256;
const SH_C0 = 0.28209479177387814;
let halfValues = null;
const FTP_FIELDS = [
  'means', 'scales', 'quats', 'opacities', 'sh_0', 'sh_n',
  'times', 'durations', 'velocity_model', 'marginal_gates',
];

function isCompressed(buffer) {
  const bytes = new Uint8Array(buffer);
  return FTZ.every((v, i) => bytes[i] === v) || FTC.every((v, i) => bytes[i] === v);
}

function magicIs(buffer, magic) {
  const bytes = new Uint8Array(buffer);
  return magic.every((v, i) => bytes[i] === v);
}

function halfToFloat(bits) {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >>> 10) & 31, fraction = bits & 1023;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * (exponent ? (1 + fraction / 1024) * 2 ** (exponent - 15) : fraction * 2 ** -24);
}

async function gunzip(bytes, expectedSize, onProgress = () => {}) {
  // Avoid native Blob/Streams decompression in the camera process. Feed a
  // bounded JS inflater in this Worker and release CPU between input batches.
  const inflater = new modules.gzip.Inflate({windowBits: 31, chunkSize: 65536});
  const result = expectedSize == null ? null : new Uint8Array(expectedSize), chunks = [];
  let offset = 0, reportedAt = performance.now(), yieldedAt = reportedAt;
  onProgress(0, expectedSize);
  inflater.onData = value => {
    if (offset + value.length > (expectedSize ?? 512 * 1048576)) throw new Error('gzip output exceeds declared size');
    if (result) result.set(value, offset); else chunks.push(value);
    offset += value.length;
  };
  try {
    for (let start = 0; start < bytes.length; start += 8192) {
      const end = Math.min(bytes.length, start + 8192);
      inflater.push(bytes.subarray(start, end), end === bytes.length);
      if (inflater.err) throw new Error(inflater.msg || 'Invalid gzip stream');
      const now = performance.now();
      if (now - reportedAt >= 100) {
        onProgress(offset, expectedSize); reportedAt = now;
      }
      if (now - yieldedAt >= 4) {await yieldDecode(); yieldedAt = performance.now();}
    }
    if (!inflater.ended) throw new Error('Truncated gzip block');
  } catch (error) {
    throw new Error(`gzip data is invalid: ${error.message}`);
  }
  if (expectedSize != null && offset !== expectedSize) throw new Error('Truncated gzip block');
  onProgress(offset, expectedSize);
  if (result) return result;
  const output = new Uint8Array(offset);let cursor = 0;
  for (const chunk of chunks) {output.set(chunk,cursor);cursor+=chunk.length;}
  return output;
}

const yieldDecode = () => new Promise(resolve => setTimeout(resolve, 0));

function unshuffle(raw, width) {
  const n = raw.length / width;
  const out = new Uint8Array(raw.length);
  for (let lane = 0; lane < width; lane++) {
    for (let i = 0; i < n; i++) out[i * width + lane] = raw[lane * n + i];
  }
  return out;
}

function unpackCodes(data, bits, n) {
  const c = bits.length;
  if (!c || !bits.every(width => Number.isInteger(width) && width >= 1 && width <= 16)) {
    throw new Error('Unsupported FTC quantization width');
  }
  const size = n * c, bytes = Math.ceil(n * bits.reduce((sum, width) => sum + width, 0) / 8);
  if (data.length < bytes) throw new Error('Truncated FTC quantization codes');
  // Common exports use byte-aligned 16-bit channels. Read them directly,
  // without a per-bit loop or an additional multi-megabyte codes buffer.
  if (bits.every(width => width === 16) && data.byteOffset % 2 === 0) {
    return new Uint16Array(data.buffer, data.byteOffset, size);
  }
  if (bits.every(width => width === 8)) return data.subarray(0, size);
  const codes = new Uint32Array(n * c);
  let offset = 0, pending = 0, available = 0;
  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < c; ch++) {
      const width = bits[ch];
      while (available < width) {
        pending |= data[offset++] << available;
        available += 8;
      }
      codes[i * c + ch] = pending & ((1 << width) - 1);
      pending >>>= width; available -= width;
    }
  }
  return codes;
}

function chunkDequant(payload, bits, n, channels) {
  const nChunks = Math.ceil(n / CHUNK);
  const metaBytes = nChunks * channels * 2 * 2;
  const meta = new Uint16Array(payload.buffer, payload.byteOffset, metaBytes / 2);
  const codes = unpackCodes(payload.subarray(metaBytes), bits, n);
  const out = new Float32Array(n * channels);
  for (let chunk = 0; chunk < nChunks; chunk++) {
    const start = chunk * CHUNK, end = Math.min(n, start + CHUNK);
    for (let ch = 0; ch < channels; ch++) {
      const base = (chunk * channels + ch) * 2;
      const lo = halfToFloat(meta[base]);
      const hi = halfToFloat(meta[base + 1]);
      const levels = (1 << bits[ch]) - 1;
      // The same endpoints apply to all 256 points in a chunk.
      for (let i = start; i < end; i++) {
        const index = i * channels + ch;
        out[index] = lo + (hi - lo) * (codes[index] / levels);
      }
    }
  }
  return out;
}

function unpackQuats(payload, n, codeBits = 10) {
  const others = [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]];
  const levels = (1 << codeBits) - 1;
  const view = new DataView(payload.buffer, payload.byteOffset, n * 4);
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const v = view.getUint32(i * 4, true);
    const largest = v & 3;
    const c0 = (v >>> 2) & levels;
    const c1 = (v >>> (2 + codeBits)) & levels;
    const c2 = (v >>> (2 + 2 * codeBits)) & levels;
    const s0 = (c0 / levels - 0.5) * Math.SQRT2;
    const s1 = (c1 / levels - 0.5) * Math.SQRT2;
    const s2 = (c2 / levels - 0.5) * Math.SQRT2;
    const o = others[largest];
    out[i * 4 + o[0]] = s0;
    out[i * 4 + o[1]] = s1;
    out[i * 4 + o[2]] = s2;
    out[i * 4 + largest] = Math.sqrt(Math.max(0, 1 - (s0 * s0 + s1 * s1 + s2 * s2)));
  }
  return out;
}

function logit(p) {
  return Math.log(p) - Math.log1p(-p);
}

function asFlat(arr, n, channels) {
  if (arr.length === n * channels) return arr;
  if (arr.length === n && channels === 1) return arr;
  throw new Error(`Bad field length ${arr.length}, expected ${n * channels}`);
}

function ftcFields(arrays, header) {
  const n = header.count | 0;
  const deg = header.shDegree | 0;
  const bands = (deg + 1) * (deg + 1) - 1;
  const means = asFlat(arrays.means, n, 3);
  const scales = asFlat(arrays.scales, n, 3);
  const quats = asFlat(arrays.quats, n, 4);
  const opacities = asFlat(arrays.opacities, n, 1);
  const sh0 = asFlat(arrays.sh_0, n, 3);
  let shn = arrays.sh_n;
  if (!shn) shn = new Float32Array(n * bands * 3);
  else shn = asFlat(shn, n, Math.max(bands, 0) * 3 || shn.length / n);
  // Pad / trim to declared SH degree
  if (shn.length !== n * bands * 3) {
    const fixed = new Float32Array(n * bands * 3);
    fixed.set(shn.subarray(0, Math.min(shn.length, fixed.length)));
    shn = fixed;
  }
  const times = asFlat(arrays.times, n, 1);
  const durations = asFlat(arrays.durations, n, 1);
  const velocity = asFlat(arrays.velocity_model, n, 3);
  const gates = asFlat(arrays.marginal_gates, n, 1);

  const fields = {
    means, scales, quats, opacities,
    sh_0: sh0, sh_n: shn, times, durations,
    velocity_model: velocity, marginal_gates: gates,
  };
  const model = {
    version: 1,
    count: n,
    shDegree: deg,
    maxDuration: header.maxDurationInf ? null : header.maxDuration,
    fields: FTP_FIELDS.map(name => ({name, length: fields[name].length})),
  };
  return {ftcFields: true, header: model, arrays: fields};
}

function ftcToFtp2(arrays, header) {
  const {header: model, arrays: fields} = ftcFields(arrays, header);
  const encoded = new TextEncoder().encode(JSON.stringify(model));
  const metaLen = Math.ceil(encoded.length / 4) * 4;
  let payload = 0;
  for (const name of FTP_FIELDS) payload += fields[name].length * 4;
  const out = new ArrayBuffer(8 + metaLen + payload);
  const bytes = new Uint8Array(out);
  bytes.set(FTP);
  new DataView(out).setUint32(4, metaLen, true);
  bytes.fill(32, 8, 8 + metaLen);
  bytes.set(encoded, 8);
  let offset = 8 + metaLen;
  for (const name of FTP_FIELDS) {
    bytes.set(new Uint8Array(fields[name].buffer, fields[name].byteOffset, fields[name].byteLength), offset);
    offset += fields[name].byteLength;
  }
  return out;
}

async function decompressFTC(buffer, onProgress = () => {}, directFields = false) {
  const view = new DataView(buffer);
  const hlen = view.getUint32(4, true);
  if (!hlen || hlen % 4 || hlen > 1048576 || hlen > buffer.byteLength - 8) {
    throw new Error('Invalid FTC1 header size');
  }
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, hlen)));
  const checked = modules.calibration.validateFtcHeader(header);
  if(8+hlen+checked.payloadBytes!==buffer.byteLength)throw new Error('FTC 分段数据被截断或长度不符。');
  if (header.version !== 1 || header.codec !== 'ftc1-chunk-gzip') {
    throw new Error('Unsupported FTC1');
  }
  const n = header.count;
  let offset = 8 + hlen;
  const arrays = {};
  const blocks = header.blocks;
  for (let bi = 0; bi < blocks.length; bi++) {
    const block = blocks[bi];
    const report = (phase, processed = 0, size = null) => onProgress({
      completed: bi, total: blocks.length, field: block.name, phase, processed, size,
    });
    report('inflate', 0, block.rawBytes);
    const comp = new Uint8Array(buffer, offset, block.compressedBytes);
    offset += block.compressedBytes;
    const raw = await gunzip(comp, block.rawBytes, (done, total) => report('inflate', done, total));
    report('convert');
    if (block.kind === 'chunk') {
    const vals = chunkDequant(raw, block.bits, n, block.channels);
      if (block.space === 'sigmoid') {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const p = Math.min(1 - 1e-6, Math.max(1e-6, vals[i]));
          out[i] = logit(p);
        }
        arrays.opacities = out;
      } else if (block.space === 'rgb') {
        const out = new Float32Array(n * 3);
        for (let i = 0; i < n * 3; i++) out[i] = (vals[i] - 0.5) / SH_C0;
        arrays.sh_0 = out;
      } else if (block.space === 'gate') {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const p = Math.min(1 - 1e-7, Math.max(1e-7, vals[i]));
          out[i] = logit(p) / 20;
        }
        arrays.marginal_gates = out;
      } else {
        arrays[block.name] = vals;
      }
    } else if (block.kind === 'quat') {
      arrays.quats = unpackQuats(raw, n, block.codeBits != null ? block.codeBits : 10);
    } else if (block.kind === 'f16') {
      // Decode shuffled halves directly. Each half is exactly representable
      // in Float32; a shared lookup also avoids millions of exponent calls.
      if (!halfValues) halfValues = Float32Array.from({length: 65536}, (_, i) => halfToFloat(i));
      const length = raw.byteLength / 2, out = new Float32Array(length);
      for (let i = 0; i < length; i++) out[i] = halfValues[raw[i] | (raw[i + length] << 8)];
      arrays.sh_n = out;
    } else {
      throw new Error(block.kind);
    }
  }
  if (directFields) {
    onProgress({completed:blocks.length,total:blocks.length,field:'render',phase:'pack'});
    return ftcFields(arrays, header);
  }
  onProgress({completed: blocks.length, total: blocks.length, field: 'done', phase: 'serialize'});
  return ftcToFtp2(arrays, header);
}

async function decompressFTZ(buffer, onProgress = () => {}) {
  if (buffer.byteLength < 8) throw new Error('Truncated FTZ header');
  const size = new DataView(buffer).getUint32(4, true);
  if (!size || size % 4 || size > 1048576 || size > buffer.byteLength - 8) throw new Error('Invalid FTZ header size');
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, size)));
  const {model, blocks, decodedBytes} = header;
  if (header.version !== 1 || header.codec !== 'gzip-byte-shuffle' || !Number.isSafeInteger(decodedBytes) ||
      decodedBytes <= 0 || decodedBytes > 2 * 1024 ** 3 || !Array.isArray(blocks) ||
      !Array.isArray(model?.fields) || blocks.length !== model.fields.length || blocks.length !== 10) {
    throw new Error('Unsupported FTZ metadata');
  }
  let modelJSON = JSON.stringify(model);
  let encoded = new TextEncoder().encode(modelJSON);
  const metadata = new Uint8Array(Math.ceil(encoded.length / 4) * 4);
  metadata.fill(32); metadata.set(encoded);
  let expectedPayload = 0, compressedBytes = 0;
  const names = new Set();
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i], field = model.fields[i];
    const width = block.dtype === 'float32' ? 4 : block.dtype === 'float16' ? 2 : 0;
    if (!width || !Number.isSafeInteger(field.length) || field.length < 0 ||
        block.name !== field.name || names.has(field.name) ||
        block.rawBytes !== field.length * width || !Number.isSafeInteger(block.compressedBytes) || block.compressedBytes < 20) {
      throw new Error('Invalid FTZ block metadata');
    }
    names.add(field.name);
    expectedPayload += field.length * 4;
    compressedBytes += block.compressedBytes;
  }
  if (expectedPayload > decodedBytes || decodedBytes - expectedPayload > 1048584 ||
      compressedBytes !== buffer.byteLength - 8 - size) throw new Error('Invalid or truncated FTZ payload');
  const result = new ArrayBuffer(8 + metadata.length + expectedPayload);
  const bytes = new Uint8Array(result);
  bytes.set(FTP);
  new DataView(result).setUint32(4, metadata.length, true);
  bytes.set(metadata, 8);
  let inputOffset = 8 + size, outputOffset = 8 + metadata.length;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i], count = model.fields[i].length;
    const shuffled = await gunzip(new Uint8Array(buffer, inputOffset, block.compressedBytes), block.rawBytes);
    if (block.dtype === 'float32') {
      for (let lane = 0; lane < 4; lane++) {
        const sourceOffset = lane * count;
        for (let j = 0; j < count; j++) bytes[outputOffset + j * 4 + lane] = shuffled[sourceOffset + j];
      }
    } else {
      const floats = new Float32Array(result, outputOffset, count);
      for (let j = 0; j < count; j++) floats[j] = halfToFloat(shuffled[j] | (shuffled[count + j] << 8));
    }
    inputOffset += block.compressedBytes;
    outputOffset += count * 4;
    onProgress({completed: i + 1, total: blocks.length, field: block.name});
  }
  return result;
}

async function decompressModel(buffer, onProgress = () => {}, directFields = false) {
  if (magicIs(buffer, FTC)) {
    return decompressFTC(buffer, onProgress, directFields);
  }
  if (magicIs(buffer, FTZ)) {
    return decompressFTZ(buffer, onProgress);
  }
  return buffer; // already FTP2
}

// FTC1 sequence extension: first clip uses the normal FTC blocks; subsequent
// complete FTC1 clips are appended. Offsets are relative to the first payload.
function inspectFtcSequence(buffer) {
  if (buffer.byteLength < 8) return null;
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x31435446) return null;
  const size = view.getUint32(4, true);
  if (!size || size % 4 || size > 1048576 || size > buffer.byteLength - 8) throw new Error('Invalid FTC header');
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, size)));
  if (!header.sequence) return null;
  const sequence = header.sequence;
  if (sequence.version !== 1 || !Array.isArray(sequence.segments) || sequence.segments.length < 2 || sequence.segments.length > 64) throw new Error('Invalid FTC sequence');
  const base = 8 + size;
  const firstLength = header.blocks.reduce((sum, block) => sum + block.compressedBytes, 0);
  let nextByte = 0, nextTime = 0;
  const segments = sequence.segments.map((part, index) => {
    const {offset, length, start, duration} = part;
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset !== nextByte || length <= 0 || length > buffer.byteLength - base - offset ||
        !Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0 || Math.abs(start - nextTime) > 1e-6) throw new Error('Invalid FTC segment bounds');
    if (index === 0 ? length !== firstLength : (length < 8 || view.getUint32(base + offset, true) !== 0x31435446)) throw new Error('Invalid FTC segment payload');
    nextByte += length; nextTime = start + duration;
    return {start, duration, byteStart:index === 0 ? 0 : base + offset, byteEnd:base + offset + length};
  });
  if (base + nextByte !== buffer.byteLength || Math.abs(nextTime - sequence.duration) > 1e-6 || !Number.isFinite(sequence.duration)) throw new Error('Truncated FTC sequence');
  return {segments, duration:nextTime};
}

return {isCompressed,decompressModel,inspectFtcSequence};
})();
modules["frustum"] = (() => {
// Conservative bounds for the FT vertex shader's projected Gaussian quad.
// No temporal-opacity culling: an order must survive playback, seeks and loops.
function makeFTFrustum(camera) {
  const { right, up, back, eye, viewportWidth: w, viewportHeight: h, fov } = camera;
  if (!right || !up || !back || !eye || !(w > 0 && h > 0 && fov > 0 && fov < 179)) return null;
  const ty = Math.tan(fov * Math.PI / 360), tx = ty * w / h;
  const focal = h / (2 * ty);
  // Shader adds .3 pixel covariance. Four pixels contain its entire quad.
  const px = tx + 4 / focal, py = ty + 4 / focal;
  const planes = [];
  for (const [axis, slope, support] of [[right, px, Math.hypot(1, 1.3*tx)], [up, py, Math.hypot(1, 1.3*ty)]]) {
    for (const sign of [-1, 1]) {
      const normal = axis.map((v,k) => sign*v - back[k]*slope);
      planes.push([...normal, -normal.reduce((s,v,k) => s + v*eye[k], 0), support]);
    }
  }
  const normal = back.map(v => -v);
  // Shader rejects a Gaussian by center depth, independent of its size.
  planes.push([...normal, -normal.reduce((s,v,k) => s + v*eye[k], 0) - camera.near, 0]);
  return planes;
}

function buildFTSpatialIndex(points, radii, scale, timeRange, blockSize = 128) {
  if (!radii || radii.length !== points.length/10 || !timeRange || timeRange.length !== 2
      || !timeRange.every(Number.isFinite) || timeRange[1] < timeRange[0]) return null;
  const count = radii.length, blocks = Math.ceil(count/blockSize);
  // Bounds contain center trajectories over the FULL segment, not just the
  // requested sort time. Separate maximum radius handles screen-space support.
  const bounds = new Float64Array(blocks*7);
  const maxScale = Math.max(...scale.map(Math.abs));
  for (let block=0; block<blocks; block++) {
    const lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
    let radius=0;
    for (let i=block*blockSize; i<Math.min(count,(block+1)*blockSize); i++) {
      const d=i*10;
      for (let k=0;k<3;k++) {
        const a=(points[d+k]+points[d+3+k]*(timeRange[0]-points[d+6]))*scale[k];
        const b=(points[d+k]+points[d+3+k]*(timeRange[1]-points[d+6]))*scale[k];
        lo[k]=Math.min(lo[k],a,b); hi[k]=Math.max(hi[k],a,b);
      }
      radius=Math.max(radius,radii[i]*maxScale);
    }
    bounds.set([...lo,...hi,radius],block*7);
  }
  return { bounds, blockSize, blocks, radii, maxScale, timeRange:[...timeRange], scale:[...scale] };
}

function ftBlockVisible(index, block, planes) {
  const o=block*7, b=index.bounds;
  for (let p=0;p<planes.length;p++) {
    const plane=planes[p], nx=plane[0],ny=plane[1],nz=plane[2],c=plane[3],support=plane[4];
    const distance=nx*b[o+(nx>=0?3:0)]+ny*b[o+(ny>=0?4:1)]+nz*b[o+(nz>=0?5:2)]+c;
    if (distance+b[o+6]*support < -1e-5) return false;
  }
  return true;
}

function ftPointVisible(points, i, index, planes) {
  const d=i*10, s=index.scale, t=index.timeRange;
  const a=t[0]-points[d+6], b=t[1]-points[d+6];
  const ax=(points[d]+points[d+3]*a)*s[0], bx=(points[d]+points[d+3]*b)*s[0];
  const ay=(points[d+1]+points[d+4]*a)*s[1], by=(points[d+1]+points[d+4]*b)*s[1];
  const az=(points[d+2]+points[d+5]*a)*s[2], bz=(points[d+2]+points[d+5]*b)*s[2];
  const radius=index.radii[i]*index.maxScale;
  for (let p=0;p<planes.length;p++) {
    const plane=planes[p], nx=plane[0],ny=plane[1],nz=plane[2],c=plane[3],support=plane[4];
    const distance=Math.max(nx*ax+ny*ay+nz*az,nx*bx+ny*by+nz*bz)+c;
    if (distance+radius*support < -1e-5) return false;
  }
  return true;
}

return {makeFTFrustum,buildFTSpatialIndex,ftBlockVisible,ftPointVisible};
})();
modules["decoder"] = (() => {
const { makeFTFrustum, ftBlockVisible } = modules["frustum"];
// FTP2 carries raw float32 FreeTimeGS++ parameters extracted from .pt.
function parseModel(buffer, modelQuality) {
  return new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength)).join(',') === '70,84,80,50'
    ? parseFTPlus(buffer, modelQuality) : parsePLY(buffer);
}

const sigmoid = x => x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));

function temporalWeight(dt, sigma, gate) {
  const pulse = sigma > 0 ? Math.exp(-.5 * (dt / sigma) ** 2) : (dt === 0 ? 1 : 0);
  return gate + (1 - gate) * pulse;
}

function parseFTPlus(buffer, modelQuality) {
  if (buffer.byteLength < 8) throw new Error('Truncated FTP2 header');
  const view = new DataView(buffer);
  const headerSize = view.getUint32(4, true);
  if (headerSize % 4 || headerSize > buffer.byteLength - 8) throw new Error('Invalid FTP2 header size');
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, headerSize)));
  const { count, shDegree, maxDuration } = header;
  if (header.version !== 1 || !Number.isSafeInteger(count) || count <= 0 ||
      ![0, 1, 2, 3].includes(shDegree) || !(maxDuration === null || Number.isFinite(maxDuration) && maxDuration > 0)) {
    throw new Error('Unsupported FTP2 metadata');
  }
  const bands = (shDegree + 1) ** 2 - 1;
  const sizes = {means: 3, scales: 3, quats: 4, opacities: 1, sh_0: 3,
    sh_n: bands * 3, times: 1, durations: 1, velocity_model: 3, marginal_gates: 1};
  const raw = {};
  let offset = 8 + headerSize;
  if (!Array.isArray(header.fields) || header.fields.length !== Object.keys(sizes).length) throw new Error('Invalid FTP2 fields');
  for (const {name, length} of header.fields) {
    if (!Object.hasOwn(sizes, name) || Object.hasOwn(raw, name) || length !== count * sizes[name] || offset + length * 4 > buffer.byteLength) {
      throw new Error(`Invalid or truncated FTP2 field: ${name}`);
    }
    raw[name] = new Float32Array(buffer, offset, length);
    offset += length * 4;
  }
  if (offset !== buffer.byteLength) throw new Error('Unexpected trailing FTP2 data');
  const iterator = packFTFields(header, raw, modelQuality);
  let next;
  do {next = iterator.next();} while (!next.done);
  return next.value;
}

const modelProfiles = {
  low: {keepPerGroup: 2, maxBands: 0},
  medium: {keepPerGroup: 3, maxBands: 3},
  high: {keepPerGroup: 4, maxBands: 15},
};

function* packFTFields(header, raw, modelQuality) {
  const {count: sourceCount, shDegree, maxDuration} = header;
  if (header.version !== 1 || !Number.isSafeInteger(sourceCount) || sourceCount <= 0 ||
      ![0, 1, 2, 3].includes(shDegree) || !(maxDuration === null || Number.isFinite(maxDuration) && maxDuration > 0)) {
    throw new Error('Unsupported FTC render metadata');
  }
  const sourceBands = (shDegree + 1) ** 2 - 1;
  for (const [name, channels] of Object.entries({means:3,scales:3,quats:4,opacities:1,sh_0:3,
    sh_n:sourceBands*3,times:1,durations:1,velocity_model:3,marginal_gates:1})) {
    if (!(raw[name] instanceof Float32Array) || raw[name].length !== sourceCount * channels) throw new Error(`Invalid FTC render field: ${name}`);
  }
  const {keepPerGroup, maxBands} = Object.hasOwn(modelProfiles, modelQuality) ? modelProfiles[modelQuality] : modelProfiles.high;
  const fullGroups = Math.floor(sourceCount / 4);
  const count = fullGroups * keepPerGroup + sourceCount % 4;
  const bands = Math.min(sourceBands, maxBands);
  const texHeight = Math.ceil(count / 1024);
  const tex = () => new Float32Array(1024 * texHeight * 4);
  const posOpa = tex(), velGate = tex(), quat = tex(), scaleSigma = tex(), colorCenter = tex();
  // Coefficient-major RGB, packed consecutively in RGBA texels per Gaussian.
  const shStride = Math.ceil(bands * 3 / 4);
  const shData = bands ? new Float32Array(1024 * Math.ceil(count * shStride / 1024) * 4) : null;
  const points = new Float32Array(count * 10);
  const radii = new Float32Array(count);
  let kept = 0;
  for (let i = 0; i < sourceCount; i++) {
    if (i && i % 8192 === 0) yield i;
    // Rotate each group's selection deterministically so the tiers are nested
    // and the lower tiers do not always drop the same position in a group.
    if (keepPerGroup < 4 && i < fullGroups * 4) {
      const rotation = Math.imul(i >>> 2, 0x9e3779b1) >>> 30;
      if (((i + rotation) & 3) >= keepPerGroup) continue;
    }
    const p = i * 3, q = i * 4, o = kept * 4, d = kept * 10;
    const alpha = sigmoid(raw.opacities[i]);
    const gate = sigmoid(20 * raw.marginal_gates[i]);
    const sigma = maxDuration === null ? Math.exp(raw.durations[i]) : maxDuration / 6 * sigmoid(raw.durations[i]);
    const center = raw.times[i];
    for (let k = 0; k < 3; k++) {
      posOpa[o+k] = points[d+k] = raw.means[p+k];
      velGate[o+k] = points[d+3+k] = raw.velocity_model[p+k];
      // Constant per-model work belongs in loading, not four times per splat/frame.
      scaleSigma[o+k] = Math.exp(raw.scales[p+k]);
      // Keep unclamped DC until higher-order SH has been added.
      colorCenter[o+k] = .5 + .28209479177387814 * raw.sh_0[p+k];
    }
    const qLength = Math.max(1e-6, Math.hypot(raw.quats[q],raw.quats[q+1],raw.quats[q+2],raw.quats[q+3]));
    for (let k=0;k<4;k++) quat[o+k] = raw.quats[q+k] / qLength;
    posOpa[o+3] = points[d+8] = alpha;
    velGate[o+3] = points[d+9] = gate;
    scaleSigma[o+3] = points[d+7] = sigma;
    colorCenter[o+3] = points[d+6] = center;
    // The shader draws a square enclosing the opacity-dependent ellipse.
    // Its largest possible screen-axis support is 2*sqrt(log(255*alpha))*sigma.
    radii[kept] = 2*Math.sqrt(Math.max(0,Math.log(255*alpha)))
      * Math.exp(Math.max(raw.scales[p],raw.scales[p+1],raw.scales[p+2])) * 1.000001;
    if (shData) for (let k = 0; k < bands * 3; k++) shData[kept*shStride*4+k] = raw.sh_n[i*sourceBands*3+k];
    kept++;
  }
  return {mode: 'ftgs', count, points, radii, posOpa, velGate, quat, scaleSigma,
    colorCenter, shData, shSize: bands * 3, texHeight};
}

async function parseFTCFields({header, arrays}, onProgress = () => {}, modelQuality) {
  const iterator = packFTFields(header, arrays, modelQuality);let yieldedAt = performance.now();
  while (true) {
    const next = iterator.next();
    if (next.done) {onProgress(header.count,header.count);return next.value;}
    onProgress(next.value,header.count);
    if (performance.now() - yieldedAt >= 4) {await new Promise(resolve => setTimeout(resolve,0));yieldedAt=performance.now();}
  }
}

function sortFTDepth(points, camera, time, scale = [1, 1, 1], visibilityWindow = 0, spatialIndex = null, stats = {}) {
  const n = points.length / 10;
  // Fail open if playback ever leaves the indexed interval or scale changes.
  if (spatialIndex && (time<spatialIndex.timeRange[0] || time>spatialIndex.timeRange[1]
      || scale.some((v,k)=>v!==spatialIndex.scale[k]))) spatialIndex=null;
  const planes=spatialIndex ? makeFTFrustum(camera) : null;
  stats.blocksRejected=0; stats.pointsRejected=0; stats.pointsTested=0;
  const depths = new Float32Array(n), ids = new Uint32Array(n);
  let count = 0, near = Infinity, far = -Infinity;
  for (let i = 0; i < n; i++) {
    if (planes && i % spatialIndex.blockSize === 0 && !ftBlockVisible(spatialIndex, Math.floor(i/spatialIndex.blockSize), planes)) {
      const skip=Math.min(spatialIndex.blockSize,n-i);
      stats.blocksRejected++; stats.pointsRejected+=skip;
      i+=skip-1;
      continue;
    }
    const d = i * 10, dt = time - points[d+6];
    // FT windows can last only milliseconds. Async orders may outlive that
    // window, a seek, or a loop wrap: keep all potentially visible FT points
    // and let the shader evaluate opacity at the actual display time.
    if (points[d+8] < 1 / 255) continue;
    // Boundary blocks stay intact. Per-point plane tests cost more than the
    // small additional reduction on multi-million-point models.
    let depth = 0;
    for (let k = 0; k < 3; k++) depth += camera.back[k] * (camera.eye[k] - (points[d+k] + points[d+3+k] * dt) * scale[k]);
    const moving = points[d+3] !== 0 || points[d+4] !== 0 || points[d+5] !== 0;
    if (!Number.isFinite(depth) || (depth <= camera.near && !moving)) continue;
    ids[count] = i;
    depths[count++] = depth;
    near = Math.min(near, depth);
    far = Math.max(far, depth);
  }
  const histogram = new Uint32Array(65536), bucket = new Uint16Array(count), order = new Uint32Array(count);
  const factor = 65535 / Math.max(1e-6, far - near);
  for (let i = 0; i < count; i++) {
    const b = Math.min(65535, Math.max(0, Math.floor((depths[i] - near) * factor)));
    bucket[i] = b;
    histogram[b]++;
  }
  let sum = 0;
  for (let b = 65535; b >= 0; b--) {
    const size = histogram[b];
    histogram[b] = sum;
    sum += size;
  }
  for (let i = 0; i < count; i++) order[histogram[bucket[i]]++] = ids[i];
  return order;
}

// Independent decoder for the published compressed dynamic PLY layout.
function parsePLY(buffer) {
  const bytes = new Uint8Array(buffer);
  const marker = new TextEncoder().encode('end_header\n');
  let offset = -1;
  outer: for (let i = 0; i < Math.min(bytes.length, 65536) - marker.length + 1; i++) {
    for (let j = 0; j < marker.length; j++) if (bytes[i + j] !== marker[j]) continue outer;
    offset = i + marker.length;
    break;
  }
  if (offset < 0) throw new Error('Missing PLY header');
  const header = new TextDecoder().decode(bytes.subarray(0, offset));
  if (!header.startsWith('ply\n') || !header.includes('format binary_little_endian 1.0')) throw new Error('Unsupported PLY encoding');
  const elements = [];
  for (const line of header.split('\n')) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'element') elements.push({ name: p[1], count: Number(p[2]), props: [] });
    else if (p[0] === 'property') elements.at(-1).props.push({ type: p[1], name: p[2] });
  }
  const chunk = elements[0];
  const vertex = elements[1];
  const sh = elements[2];
  const names = ['packed_position', 'packed_rotation', 'packed_scale', 'packed_color', 'packed_motion', 'packed_time'];
  if (
    chunk?.name !== 'chunk' ||
    chunk.props.length !== 28 ||
    chunk.props.some(p => p.type !== 'float') ||
    vertex?.name !== 'vertex' ||
    vertex.props.length !== 6 ||
    vertex.props.some((p, i) => p.type !== 'uint' || p.name !== names[i])
  ) throw new Error('Unsupported compressed dynamic PLY layout');
  const shSize = sh?.props.length || 0;
  if (
    sh &&
    (sh.name !== 'sh' ||
      sh.count !== vertex.count ||
      ![9, 24, 45].includes(shSize) ||
      sh.props.some(p => p.type !== 'uchar'))
  ) throw new Error('Unsupported SH layout');
  const expected = offset + chunk.count * 112 + vertex.count * 24 + vertex.count * shSize;
  if (expected !== buffer.byteLength) throw new Error(`Truncated PLY: expected ${expected} bytes, received ${buffer.byteLength}`);
  const view = new DataView(buffer);
  const chunks = new Float32Array(chunk.count * 28);
  for (let i = 0; i < chunks.length; i++) chunks[i] = view.getFloat32(offset + i * 4, true);
  offset += chunks.byteLength;
  const count = vertex.count;
  const packed = new Uint32Array(count * 4);
  const dynamic = new Uint32Array(count * 2);
  // xyz, motion xyz, time center, time sigma, alpha; retained by sorting worker.
  const points = new Float32Array(count * 9);
  for (let i = 0; i < count; i++) {
    const c = (i >>> 8) * 28;
    const v = offset + i * 24;
    const d = i * 9;
    for (let j = 0; j < 4; j++) packed[i * 4 + j] = view.getUint32(v + j * 4, true);
    const pos = packed[i * 4];
    const motion = view.getUint32(v + 16, true);
    const time = view.getUint32(v + 20, true);
    dynamic[i * 2] = motion;
    dynamic[i * 2 + 1] = time;
    const fractions = [(pos >>> 21) / 2047, ((pos >>> 11) & 1023) / 1023, (pos & 2047) / 2047];
    const mf = [(motion >>> 21) / 2047, ((motion >>> 11) & 1023) / 1023, (motion & 2047) / 2047];
    for (let k = 0; k < 3; k++) {
      points[d + k] = chunks[c + k] + (chunks[c + 3 + k] - chunks[c + k]) * fractions[k];
      points[d + 3 + k] = chunks[c + 18 + k] + (chunks[c + 21 + k] - chunks[c + 18 + k]) * mf[k];
    }
    // packed_time: high 11 bits = log sigma, middle 10 bits = time center.
    points[d + 6] = chunks[c + 26] + (chunks[c + 27] - chunks[c + 26]) * ((time >>> 11) & 1023) / 1023;
    points[d + 7] = Math.exp(chunks[c + 24] + (chunks[c + 25] - chunks[c + 24]) * (time >>> 21) / 2047);
    points[d + 8] = (packed[i * 4 + 3] & 255) / 255;
  }
  let shData = null;
  if (shSize) {
    const stride = Math.ceil(shSize / 16) * 16;
    shData = new Uint8Array(count * stride);
    const source = new Uint8Array(buffer, offset + count * 24, count * shSize);
    for (let i = 0; i < count; i++) shData.set(source.subarray(i * shSize, (i + 1) * shSize), i * stride);
  }
  return { count, chunks, packed, dynamic, points, shData, shSize };
}

function sortDepth(points, camera, time, scale = [1, 1, 1], visibilityWindow = 0) {
  const n = points.length / 9;
  const depths = new Float32Array(n);
  const ids = new Uint32Array(n);
  let count = 0;
  let near = Infinity;
  let far = -Infinity;
  for (let i = 0; i < n; i++) {
    const d = i * 9;
    const center = points[d + 6];
    const dt = time - center;
    const sigma = points[d + 7];
    // The GPU renders at a newer time than this asynchronous sort. Retain
    // anything visible in that interval; the shader applies exact lifetime.
    const visibilityDt = Math.max(0, Math.abs(dt) - visibilityWindow);
    const temporal = center <= -10 ? 1 : Math.exp(-.5 * (visibilityDt / sigma) ** 2);
    const opacity = points[d + 8] * temporal;
    if (temporal < .05 || opacity < 1 / 255) continue;
    const moving = center > -5 ? dt : 0;
    let depth = 0;
    for (let k = 0; k < 3; k++) depth += camera.back[k] * (camera.eye[k] - (points[d + k] + points[d + 3 + k] * moving) * scale[k]);
    if (!Number.isFinite(depth) || depth < camera.near) continue;
    depths[count] = depth;
    ids[count] = i;
    count++;
    near = Math.min(near, depth);
    far = Math.max(far, depth);
  }
  const bins = 65536;
  const histogram = new Uint32Array(bins);
  const bucket = new Uint16Array(count);
  const result = new Uint32Array(count);
  const factor = (bins - 1) / Math.max(1e-6, far - near);
  for (let i = 0; i < count; i++) {
    const b = Math.min(bins - 1, Math.max(0, Math.floor((depths[i] - near) * factor)));
    bucket[i] = b;
    histogram[b]++;
  }
  let sum = 0;
  for (let b = bins - 1; b >= 0; b--) {
    const size = histogram[b];
    histogram[b] = sum;
    sum += size;
  }
  for (let i = 0; i < count; i++) result[histogram[bucket[i]]++] = ids[i];
  return result;
}

return {parseModel,parseFTCFields,sigmoid,temporalWeight,parseFTPlus,sortFTDepth,parsePLY,sortDepth};
})();
// Inserted into worker.js by tools/embed-worker.py. Rendering and visibility
// evaluation stay on the GPU; only the transparent draw order crosses threads.
modules["frame-sort"] = (() => {
let wasmSort = null;
let wasmSortTried = false;
function getWasmSort() {
  if (!wasmSortTried) {
    wasmSortTried = true;
    try { wasmSort = modules["sort-simd"]?.createSortSimdSync?.() ?? null; }
    catch { wasmSort = null; }
  }
  return wasmSort;
}

// Exact float32 radix order, including negative world-space depths. Uses WASM SIMD128
// when available, falling back to three 11-bit JS passes with reused scratch.
function sortPositiveDepths(ids, depths, count=ids.length, scratch={}) {
  if (count <= 0) return {ids: new Uint32Array(0), depths: new Float32Array(0)};
  const simd = count >= 64 ? getWasmSort() : null;
  if (simd) {
    if (!scratch.a) scratch.a = new Uint32Array(0);
    const out = simd.sortRadixF32(ids, depths, count);
    if (out) return out;
  }
  if (!scratch.a || scratch.a.length < count) {
    scratch.a = new Uint32Array(count);
    scratch.b = new Uint32Array(count);
    scratch.keys = new Uint32Array(count);
  }
  const h0 = scratch.h0 || (scratch.h0 = new Uint32Array(2048));
  const h1 = scratch.h1 || (scratch.h1 = new Uint32Array(2048));
  const h2 = scratch.h2 || (scratch.h2 = new Uint32Array(2048));
  const keys = scratch.keys;
  const bits = new Uint32Array(depths.buffer, depths.byteOffset, count);
  h0.fill(0); h1.fill(0); h2.fill(0);
  for (let i = 0; i < count; i++) {
    const v = bits[i];
    const k = (v & 0x80000000) ? v : ((~v ^ 0x80000000) >>> 0);
    keys[i] = k;
    h0[k & 2047]++;
    h1[(k >>> 11) & 2047]++;
    h2[k >>> 22]++;
  }
  const k0 = keys[0];
  const do0 = h0[k0 & 2047] !== count;
  const do1 = h1[(k0 >>> 11) & 2047] !== count;
  const do2 = h2[k0 >>> 22] !== count;
  let a = scratch.a, b = scratch.b;
  let initialized = false;
  if (do0) {
    let sum = 0;
    for (let i = 0; i < 2048; i++) { const n = h0[i]; h0[i] = sum; sum += n; }
    for (let i = 0; i < count; i++) { a[h0[keys[i] & 2047]++] = i; }
    initialized = true;
  }
  if (do1) {
    let sum = 0;
    for (let i = 0; i < 2048; i++) { const n = h1[i]; h1[i] = sum; sum += n; }
    if (!initialized) {
      for (let i = 0; i < count; i++) { a[h1[(keys[i] >>> 11) & 2047]++] = i; }
      initialized = true;
    } else {
      for (let i = 0; i < count; i++) { const id = a[i]; b[h1[(keys[id] >>> 11) & 2047]++] = id; }
      const tmp = a; a = b; b = tmp;
    }
  }
  if (do2) {
    let sum = 0;
    for (let i = 0; i < 2048; i++) { const n = h2[i]; h2[i] = sum; sum += n; }
    if (!initialized) {
      for (let i = 0; i < count; i++) { a[h2[keys[i] >>> 22]++] = i; }
      initialized = true;
    } else {
      for (let i = 0; i < count; i++) { const id = a[i]; b[h2[keys[id] >>> 22]++] = id; }
      const tmp = a; a = b; b = tmp;
    }
  }
  const order = new Uint32Array(count), z = new Float32Array(count);
  if (!initialized) {
    order.set(ids.subarray(0, count));
    z.set(depths.subarray(0, count));
  } else {
    for (let i = 0; i < count; i++) { const idx = a[i]; order[i] = ids[idx]; z[i] = depths[idx]; }
  }
  return {ids: order, depths: z};
}

class FTFrameSorter {
  constructor(points,camera,scale,index,timeRange,visibilityWindow=0,reference=null) {
    this.radix=reference?.radix??sortPositiveDepths;
    this.referenceScan=reference?.scan;
    this.points=points;this.scale=scale;this.timeRange=timeRange;
    this.window=Math.max(0,visibilityWindow);
    const n=points.length/10,statics=[],moving=[],low=[],high=[];
    for(let id=0;id<n;id++) {
      const d=id*10,alpha=points[d+8];
      if(alpha<1/255)continue;
      if(points[d+3]===0&&points[d+4]===0&&points[d+5]===0)statics.push(id);
      else {
        const gate=points[d+9],threshold=(1/255/alpha-gate)/(1-gate);
        const half=gate*alpha>=1/255?Infinity:points[d+7]*Math.sqrt(Math.max(0,-2*Math.log(threshold)));
        moving.push(id);
        low.push(points[d+6]-half-this.window-1e-6);
        high.push(points[d+6]+half+this.window+1e-6);
      }
    }
    this.staticIds=Uint32Array.from(statics);this.ids=Uint32Array.from(moving);
    this.low=Float64Array.from(low);this.high=Float64Array.from(high);
    this.mv=new Float32Array(moving.length*6);
    for(let j=0;j<moving.length;j++) {
      const d=moving[j]*10,t=points[d+6],m=j*6;
      const vx=points[d+3]*scale[0],vy=points[d+4]*scale[1],vz=points[d+5]*scale[2];
      this.mv[m]=points[d]*scale[0]-vx*t;
      this.mv[m+1]=points[d+1]*scale[1]-vy*t;
      this.mv[m+2]=points[d+2]*scale[2]-vz*t;
      this.mv[m+3]=vx;this.mv[m+4]=vy;this.mv[m+5]=vz;
    }
    this.origin=this.referenceScan?new Float64Array(moving.length):null;
    this.rate=this.referenceScan?new Float64Array(moving.length):null;
    this.nb0=0;this.nb1=0;this.nb2=-1;
    this.workIds=new Uint32Array(moving.length);this.workZ=new Float32Array(moving.length);
    this.staticZ=new Float32Array(statics.length);this.scratch={};this.staticScratch={};
    this.stats={blocksRejected:0,pointsRejected:0,cameraBuilds:0};
    this.makeTimeBins();this.updateCamera(camera);
  }

  updateCamera(camera) {
    // Translation adds the same constant to every depth. Pan, dolly, roll,
    // resize and quality changes therefore do not rebuild depth projections.
    const back=camera.back;
    if(this.back&&back.every((v,k)=>v===this.back[k]))return;
    this.back=[...back];this.stats.cameraBuilds++;
    this.nb0=-back[0];this.nb1=-back[1];this.nb2=-back[2];
    const p=this.points,s=this.scale;
    for(let j=0;j<this.staticIds.length;j++) {
      const d=this.staticIds[j]*10;
      this.staticZ[j]=-(back[0]*p[d]*s[0]+back[1]*p[d+1]*s[1]+back[2]*p[d+2]*s[2]);
    }
    this.fixed=this.radix(this.staticIds,this.staticZ,this.staticIds.length,this.staticScratch);
    if(this.referenceScan) {
      for(let j=0;j<this.ids.length;j++) {
        const d=this.ids[j]*10,t=p[d+6];
        let origin=0,rate=0;
        for(let k=0;k<3;k++) {
          origin-=back[k]*(p[d+k]-p[d+3+k]*t)*s[k];
          rate-=back[k]*p[d+3+k]*s[k];
        }
        this.origin[j]=origin;this.rate[j]=rate;
      }
    }
  }

  makeTimeBins() {
    const t=this.timeRange;
    if(!t||!t.every(Number.isFinite)||!(t[1]>t[0]))return;
    const count=Math.min(256,Math.max(1,Math.ceil((t[1]-t[0])*100)));
    const factor=count/(t[1]-t[0]),counts=new Uint32Array(count),persistent=[];
    const interval=i=>[Math.max(0,Math.floor((this.low[i]-t[0])*factor)),Math.min(count-1,Math.floor((this.high[i]-t[0])*factor))];
    let total=0;
    for(let i=0;i<this.ids.length;i++) {
      const [a,b]=interval(i);if(b<a)continue;
      if(b-a+1>count/2){persistent.push(i);continue;}
      total+=b-a+1;if(total>4_000_000)return;
      for(let j=a;j<=b;j++)counts[j]++;
    }
    const offsets=new Uint32Array(count+1);
    for(let j=0;j<count;j++)offsets[j+1]=offsets[j]+counts[j];
    const cursor=offsets.slice(),ids=new Uint32Array(total);
    for(let i=0;i<this.ids.length;i++) {
      const [a,b]=interval(i);if(b<a||b-a+1>count/2)continue;
      for(let j=a;j<=b;j++)ids[cursor[j]++]=i;
    }
    this.bins={offsets,ids,factor,count,persistent:Uint32Array.from(persistent)};
  }

  sort(time,full=false) {
    const started=performance.now();let candidates=null;
    if(!full&&this.bins&&time>=this.timeRange[0]&&time<=this.timeRange[1]) {
      const b=Math.min(this.bins.count-1,Math.floor((time-this.timeRange[0])*this.bins.factor));
      candidates=this.bins.ids.subarray(this.bins.offsets[b],this.bins.offsets[b+1]);
    }
    const persistent=candidates?this.bins.persistent:null;
    const pLen=persistent?persistent.length:0;
    const cLen=candidates?candidates.length:this.ids.length;
    const total=candidates?cLen+pLen:cLen;
    const low=this.low,high=this.high,ids=this.ids,mv=this.mv;
    const nb0=this.nb0,nb1=this.nb1,nb2=this.nb2;
    const workIds=this.workIds,workZ=this.workZ;
    let count=0;
    if(this.referenceScan) {
      count=this.referenceScan(time,full,candidates,persistent,total);
    } else if(candidates) {
      for(let j=0;j<pLen;j++) {
        const i=persistent[j];
        if(time<low[i]||time>high[i])continue;
        const m=i*6;
        const z=nb0*(mv[m]+mv[m+3]*time)+nb1*(mv[m+1]+mv[m+4]*time)+nb2*(mv[m+2]+mv[m+5]*time);
        if(z!==z||z===Infinity||z===-Infinity)continue;
        workIds[count]=ids[i];workZ[count++]=z;
      }
      for(let j=0;j<cLen;j++) {
        const i=candidates[j];
        if(time<low[i]||time>high[i])continue;
        const m=i*6;
        const z=nb0*(mv[m]+mv[m+3]*time)+nb1*(mv[m+1]+mv[m+4]*time)+nb2*(mv[m+2]+mv[m+5]*time);
        if(z!==z||z===Infinity||z===-Infinity)continue;
        workIds[count]=ids[i];workZ[count++]=z;
      }
    } else if(full) {
      for(let i=0;i<cLen;i++) {
        const m=i*6;
        const z=nb0*(mv[m]+mv[m+3]*time)+nb1*(mv[m+1]+mv[m+4]*time)+nb2*(mv[m+2]+mv[m+5]*time);
        if(z!==z||z===Infinity||z===-Infinity)continue;
        workIds[count]=ids[i];workZ[count++]=z;
      }
    } else {
      for(let i=0;i<cLen;i++) {
        if(time<low[i]||time>high[i])continue;
        const m=i*6;
        const z=nb0*(mv[m]+mv[m+3]*time)+nb1*(mv[m+1]+mv[m+4]*time)+nb2*(mv[m+2]+mv[m+5]*time);
        if(z!==z||z===Infinity||z===-Infinity)continue;
        workIds[count]=ids[i];workZ[count++]=z;
      }
    }
    const scanned=performance.now();
    const moving=this.radix(workIds,workZ,count,this.scratch),fixed=this.fixed;
    const sorted=performance.now();
    let order;
    if(fixed.ids.length===0) {
      order=moving.ids;
    } else if(count===0) {
      order=fixed.ids.slice();
    } else {
      order=new Uint32Array(fixed.ids.length+count);
      const fIds=fixed.ids,fZ=fixed.depths,mIds=moving.ids,mZ=moving.depths,fLen=fIds.length;
      let a=0,b=0,o=0;
      while(a<fLen&&b<count)order[o++]=fZ[a]>=mZ[b]?fIds[a++]:mIds[b++];
      if(a<fLen){order.set(fIds.subarray(a),o);o+=fLen-a;}
      if(b<count)order.set(mIds.subarray(b),o);
    }
    Object.assign(this.stats,{staticCached:fixed.ids.length,dynamicCandidates:total,dynamicVisible:count,
      dynamicScanMs:scanned-started,dynamicSortMs:sorted-scanned,mergeMs:performance.now()-sorted});
    return order;
  }
}
return {sortPositiveDepths,FTFrameSorter};
})();

modules["worker"] = (() => {
const { decompressModel } = modules["decompress"];
const { parseModel, parseFTCFields, sortDepth } = modules["decoder"];
const { buildFTSpatialIndex } = modules["frustum"];
const { FTFrameSorter } = modules["frame-sort"];
let model = null;
let generation = 0;
let referenceSort = null;
onmessage = async ({ data: m }) => {
  try {
    if(m.type==='inspect-file'){
      const metadata=await modules.calibration.inspectLocalFtc(m.file,(completed,total)=>postMessage({type:'inspecting',completed,total}));
      postMessage({type:'inspected-file',metadata});return;
    }
    if (m.type === 'load') {
      generation = m.generation;
      model = null;
      referenceSort = null;
      if (m.referenceSort) {
        // Only a benchmark can opt into the old algorithms. Never load a URL from a message.
        if (!self.benchFtcSort) importScripts('../bench/ftc-reference.js');
        referenceSort = self.benchFtcSort(m.referenceSort);
      }
      const started = performance.now(), phases = [];
      let lastPhase = null, phaseStarted = started, lastProgress = {completed: 0, total: 1};
      const markPhase = (field, phase) => {
        const key = `${field}:${phase}`, now = performance.now();
        if (key === lastPhase) return;
        if (lastPhase) phases.push({step: lastPhase, ms: +(now - phaseStarted).toFixed(2)});
        lastPhase = key; phaseStarted = now;
      };
      let input=m.buffer;
      if(m.file){
        postMessage({type:'reading',generation,completed:0,total:m.file.size});
        input=await m.file.arrayBuffer();
        if(generation!==m.generation)return;
        postMessage({type:'reading',generation,completed:input.byteLength,total:m.file.size});
      }
      const buffer = await decompressModel(input, progress => {
        lastProgress = progress;
        markPhase(progress.field, progress.phase || 'decode');
        if (generation === m.generation) postMessage({type: 'decompressing', generation, codec:'pako-2.2.0', ...progress});
      }, true);
      // A newer segment/seek can supersede this load while gzip is running.
      if (generation !== m.generation) return;
      markPhase('render', 'pack');
      postMessage({type: 'decompressing', generation, ...lastProgress, field: 'render', phase: 'pack'});
      const pack = quality => buffer.ftcFields ? parseFTCFields(buffer,(processed,size)=>{
        if(generation === m.generation)postMessage({type:'decompressing',generation,codec:'pako-2.2.0',...lastProgress,field:'render',phase:'pack',processed,size});
      }, quality) : parseModel(buffer, quality);
      let decoded = await pack(m.calibrationBasis ? 'high' : m.modelQuality);
      if (generation !== m.generation) return;
      const calibration=m.calibrationBasis?await modules.calibration.sampleFtcCalibration(decoded,m.duration,m.calibrationBasis):null;
      if (generation !== m.generation) return;
      if (m.calibrationBasis && ['low', 'medium'].includes(m.modelQuality)) {
        decoded = null;
        decoded = await pack(m.modelQuality);
      }
      if (generation !== m.generation) return;
      model = decoded;
      markPhase('done', 'done');
      const timings = {totalMs: +(performance.now() - started).toFixed(2), codec:'pako-2.2.0',directFields:!!buffer.ftcFields,
        avoidedCopyBytes:buffer.ftcFields?Object.values(buffer.arrays).reduce((sum,a)=>sum+a.byteLength,0):0,phases};
      if (model.mode === 'ftgs') {
        const { count, posOpa, velGate, quat, scaleSigma, colorCenter, shData, shSize, texHeight } = model;
        const arrays = [posOpa.buffer, velGate.buffer, quat.buffer, scaleSigma.buffer, colorCenter.buffer];
        if (shData) arrays.push(shData.buffer);
        postMessage({
          type: 'loaded',
          mode: 'ftgs',
          timings,
          calibration,
          generation,
          count,
          posOpa,
          velGate,
          quat,
          scaleSigma,
          colorCenter,
          shData,
          shSize,
          texHeight,
        }, arrays);
        model.posOpa = model.velGate = model.quat = model.scaleSigma = model.colorCenter = model.shData = null;
      } else {
        const { count, chunks, packed, dynamic, shData, shSize } = model;
        const arrays = [chunks.buffer, packed.buffer, dynamic.buffer];
        if (shData) arrays.push(shData.buffer);
        postMessage({ type: 'loaded', mode: 'ply', generation, timings, count, chunks, packed, dynamic, shData, shSize }, arrays);
        model.chunks = model.packed = model.dynamic = model.shData = null;
      }
    } else if (m.type === 'sort' && model && m.generation === generation) {
      const begin = performance.now();
      let stats={};
      let order;
      if(model.mode==='ftgs') {
        const key=JSON.stringify([m.scale,m.timeRange,m.visibilityWindow||0]);
        if(model.frameSortKey!==key) {
          model.frameSorter=new FTFrameSorter(model.points,m.camera,m.scale,null,m.timeRange,m.visibilityWindow||0,referenceSort);
          model.frameSortKey=key;
        }
        model.frameSorter.updateCamera(m.camera);
        order=model.frameSorter.sort(m.time,!!m.full);
        stats=model.frameSorter.stats;
      } else order=sortDepth(model.points,m.camera,m.time,m.scale,m.visibilityWindow||0);
      postMessage({ type: 'sorted', generation, order, camera:m.camera, stats, time: m.time, ms: performance.now() - begin, serial: m.serial }, [order.buffer]);
    }
  } catch (error) {
    postMessage({ type: 'error', generation: m.generation, message: error.message });
  }
};

return {};
})();
