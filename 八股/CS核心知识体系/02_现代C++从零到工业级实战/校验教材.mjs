// 默认只核对文档。--run 编译本地教材中的主例及回放程序，不执行任何讲义命令。
import {readFileSync, readdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const here=dirname(fileURLToPath(import.meta.url));
const read=f=>readFileSync(f,'utf8').replaceAll('\r','');
const index=read(join(here,'README.md'));
const route=[...index.matchAll(/^\| \d+ \| \[CPP-(\d+) .*?\]\(<(.+?\.md)>\)/gm)];
const nodes=[...index.matchAll(/\[P(\d{3}) [^\]]+\]\(<([^>]+)#P(\d{3})>\)/g)];
assert.equal(nodes.length,135);
const seen=new Set(),lessons=new Map();
for(const [,n,file,anchor] of nodes){
    assert.equal(n,anchor);
    assert.ok(!seen.has(n)&&+n>0&&+n<=135,n);
    const source=read(resolve(here,file));
    assert.ok(new RegExp('^#{2,3} P'+n+'$','m').test(source),n);
    seen.add(n);
}
function extract(s,id) {
    const body=s.split('<!-- '+id+':main -->');
    assert.equal(body.length,2);
    const code=body[1].match(/^\s*```cpp\n([\s\S]+?)^```/m)?.[1];
    assert.ok(code?.includes('int main(')&&code.includes('//'),id);
    return code;
}
for(const [,id,file] of route){
    const s=read(resolve(here,file));
    assert.ok(s.includes('id: CPP-'+id+'\n')&&!lessons.has(id),id);
    const deps=s.split('prerequisites:')[1].split('status:')[0];
    for(const [,x] of deps.matchAll(/CPP-(\d+)/g))assert.ok(lessons.has(x),id+' 依赖 '+x);
    for(const phrase of ['先解决一个问题','```mermaid','主实验','面试问题','独立练习','规则依据'])
        assert.ok(s.includes(phrase),id+phrase);
    lessons.set(id,extract(s,'lesson'));
}
assert.equal(lessons.size,40);
const replay=extract(read(join(here,'行情回放实践.md')),'replay');
console.log('课程顺序、先修与专题锚点通过，共 40 课、135 个专题。');
if(!process.argv.includes('--run'))process.exit(0);
const dir=mkdtempSync(join(tmpdir(),'lessons-'));
console.log('测试目录',dir);
function build(id,src){
    writeFileSync(join(dir,id+'.cpp'),src);
    const exe=join(dir,id+(process.platform==='win32'?'.exe':''));
    const run=spawnSync('g++',['-std=c++20','-Wall','-Wextra','-pedantic-errors',id+'.cpp','-o',exe],
        {cwd:dir,timeout:60000,encoding:'utf8'});
    assert.equal(run.status,0,id+' '+(run.error||run.stderr));
    return (...args)=>spawnSync(exe,args,{cwd:dir,input:'',encoding:'utf8',timeout:8000});
}
for(const [id,src] of lessons) {
    const r=build(id,src)();
    assert.equal(r.status,0,id+' '+r.stderr);
}
console.log('40 个主例编译并以 0 退出。');
const app=build('replay',replay);
assert.equal(app().status,1);
assert.equal(app('missing.txt').status,2);
for(const [input,out,err] of [
    ['','rejected 0',''],
    ['B 105\nA 3\nB 8x\nC 0\n\nB 7','A 1 3\nB 2 112\nrejected 3','3 syntax\n4 price\n5 syntax'],
    ['A 0\na 9\n','rejected 2','1 price\n2 symbol'],
    ['A +01\nA 0002\nA 2.0\nA 2 3','A 2 3\nrejected 2','3 syntax\n4 syntax'],
    ['ABCDEFGH 1000000\nABCDEFGHI 1\nA 1000001','ABCDEFGH 1 1000000\nrejected 2','2 symbol\n3 price'],
    ['B 2\r\nB 1\r\n','B 2 3\nrejected 0','']
]){
    writeFileSync(join(dir,'input.txt'),input);
    const r=app('input.txt');
    assert.equal(r.status,0);
    assert.equal(r.stdout.replaceAll('\r','').trimEnd(),out);
    assert.equal(r.stderr.replaceAll('\r','').trimEnd(),err);
}
const test=replay.slice(0,replay.indexOf('int main('))+`
#include <cassert>
int main(){
    constexpr auto H=std::numeric_limits<long long>::max();
    Stats s{1,H-1};
    assert(!s.add(2) && s.sum==H-1 && s.count==1);
    assert(s.add(1) && s.sum==H && s.count==2);
    std::istringstream in("X 42");
    std::ostringstream out,err;
    in.setstate(std::ios::badbit);
    assert(replay(in,out,err)==3 && out.str().empty());
    in.clear();
    out.setstate(std::ios::badbit);
    assert(replay(in,out,err)==4);
}`;
assert.equal(build('boundaries',test)().status,0);
console.log('回放的 8 组命令行用例及累计边界、流失败检查通过。');
