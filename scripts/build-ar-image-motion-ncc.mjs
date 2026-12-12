import fs from 'node:fs';
// Scalar f64 WASM. ABI: side, search, templateNorm, templateSum; template@0, image@648, scores@16384.
// Each correlation accumulates sum, square and dot in the original row-major order. No SIMD or reassociation.
const u=n=>{const a=[];do{let b=n&127;n>>>=7;if(n)b|=128;a.push(b);}while(n);return a;};
const si=n=>{const a=[];let more=true;while(more){let b=n&127;n>>=7;more=!((n===0&&(b&64)===0)||(n===-1&&(b&64)!==0));if(more)b|=128;a.push(b);}return a;};
const str=s=>[...u(s.length),...Buffer.from(s)],flat=(...x)=>x.flat(Infinity);
const ic=n=>[0x41,...si(n)],fc=n=>{const b=Buffer.alloc(8);b.writeDoubleLE(n);return [0x44,...b];};
const get=n=>[0x20,...u(n)],set=n=>[0x21,...u(n)],add=(a,b)=>flat(a,b,0x6a),mul=(a,b)=>flat(a,b,0x6c);
const fadd=(a,b)=>flat(a,b,0xa0),fsub=(a,b)=>flat(a,b,0xa1),fmul=(a,b)=>flat(a,b,0xa2),fdiv=(a,b)=>flat(a,b,0xa3);
const load=address=>flat(address,0x2b,3,0),store=(address,value)=>flat(address,value,0x39,3,0);
// loop variable is a local i32; body must balance stack. block/loop add two labels.
const loop=(index,limit,body)=>flat(ic(0),set(index),0x02,0x40,0x03,0x40,get(index),limit,0x4e,0x0d,1,
 body,add(get(index),ic(1)),set(index),0x0c,0,0x0b,0x0b);
const count=add(mul(get(1),ic(2)),ic(1));
const pixel=flat(
 load(add(ic(648),mul(add(mul(add(get(4),get(6)),get(0)),add(get(5),get(7))),ic(8)))),set(14),
 load(mul(get(8),ic(8))),set(15),
 fadd(get(11),get(14)),set(11),fadd(get(12),fmul(get(14),get(14))),set(12),fadd(get(13),fmul(get(14),get(15))),set(13),
 add(get(8),ic(1)),set(8));
const correlation=flat(fc(0),set(11),fc(0),set(12),fc(0),set(13),ic(0),set(8),
 loop(6,ic(9),loop(7,ic(9),pixel)),fsub(get(12),fdiv(fmul(get(11),get(11)),fc(81))),set(16),
 get(16),fc(324),0x63,0x04,0x7c,fc(-Infinity),0x05,
 fdiv(fsub(get(13),fmul(fdiv(get(11),fc(81)),get(3))),flat(fmul(get(16),get(2)),0x9f)),0x0b,set(17),
 store(add(ic(16384),mul(add(mul(get(4),count),get(5)),ic(8))),get(17)));
const body=flat([2,7,0x7f,7,0x7c],loop(4,count,loop(5,count,correlation)),0x0b);
const section=(id,payload)=>[id,...u(payload.length),...payload];
const bytes=Uint8Array.from(flat([0,97,115,109,1,0,0,0],
 section(1,[1,0x60,4,0x7f,0x7f,0x7c,0x7c,0]),section(3,[1,0]),section(5,[1,0,1]),
 section(7,flat(2,str('memory'),2,0,str('correlate'),0,0)),section(10,flat(1,u(body.length),body))));
const module=new WebAssembly.Module(bytes);const instance=new WebAssembly.Instance(module);
if(!instance.exports.correlate||!instance.exports.memory)throw Error('missing ABI');
const target = 'src/lib/ar-image-motion-ncc.ts';
const source = fs.readFileSync(target, 'utf8');
const match = source.match(/const motionNccBytes = new Uint8Array\((\[[^;]+\])\);/);
if (!match) throw Error('找不到内核字节入口');
const frozen = Uint8Array.from(JSON.parse(match[1]));
if (process.argv.includes('--write')) {
    fs.writeFileSync(target, source.replace(match[1], JSON.stringify([...bytes])));
} else if (!Buffer.from(frozen).equals(Buffer.from(bytes))) {
    throw Error('内核生成字节与源码不一致');
}
console.log('相关性内核重建通过：'+bytes.length+'字节，固定64KiB内存');
