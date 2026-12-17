// 只读取讲义、检查结构并提取代码。不会安装依赖或自动执行讲义中的命令。
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const read = f => readFileSync(f, 'utf8').replaceAll('\r\n', '\n');
const pick = process.argv[2] ?? '--check';
const index = read(join(here, '逐课实验导航.md'));
const entries = [...index.matchAll(/^- \[(P\d{3}) [^\n]+?\]\(<(.+?)#(P\d{3})>\)/gm)];
const sources = new Set();
const lessons = new Map();
for (const [, id, path, anchor] of entries) {
    const file = resolve(here, path);
    const rel = relative(root, file);
    if (isAbsolute(rel) || rel.startsWith('..') || id !== anchor || lessons.has(id))
        throw Error('导航重复或路径错误 ' + id);
    const pieces = read(file).split('## ' + id + '\n');
    if (pieces.length !== 2) throw Error('章节锚点缺失或重复 ' + id);
    const raw = pieces[1].split(/\n## P\d{3}\n|<!-- roadmap135:end -->/)[0];
    const section = /^> \[!example\]- /m.test(raw) ? raw.replace(/^> ?/gm,'') : raw;
    for (const tag of ['机制与边界','执行图解','完整实验','面试自测','实战练习','参考回答','验收思路与错误定位'])
        if (!section.includes(tag)) throw Error(id + ' 缺少 ' + tag);
    const blocks = [...section.matchAll(/^```(\w+)\n([\s\S]*?)^```/gm)];
    const cpp = blocks.filter(b => b[1] === 'cpp');
    const extended = section.includes('#### 第二实验');
    if (cpp.length !== (extended ? 2 : 1) || !blocks.some(b => b[1] === 'mermaid' && b[2].includes('-->')))
        throw Error('缺源码或流程图 ' + id);
    const source = cpp[0][2];
    for(const [, , code] of cpp){
        const hash = createHash('sha256').update(code).digest('hex');
        if (!code.includes('int main(') || !code.includes('//') || sources.has(hash))
            throw Error('程序无入口、缺注释或重复 ' + id);
        sources.add(hash);
    }
    lessons.set(id,{source,extra:cpp[1]?.[2],blocks,rel});
}
for (let i=1; i<=135; i++) {
    const id='P'+String(i).padStart(3,'0');
    if (!lessons.has(id)) throw Error('缺失 '+id);
}
if (lessons.size!==135) throw Error('节点总数不符');
console.log('结构检查通过，共 135 节，'+sources.size+' 份独立程序。此检查不编译程序。');
if (pick === '--check') process.exit(0);
if (pick !== '--all' && !lessons.has(pick)) throw Error('参数示例 P047、--all 或 --check');
const out = mkdtempSync(join(tmpdir(),'cpp-roadmap-'));
for (const [id,{source,extra,blocks,rel}] of lessons) {
    if (pick !== '--all' && pick !== id) continue;
    const dir=join(out,id);
    mkdirSync(dir);
    writeFileSync(join(dir,'demo.cpp'),source);
    if(extra) writeFileSync(join(dir,'practice.cpp'),extra);
    for (const [,lang,body] of blocks) {
        if (lang==='cmake') writeFileSync(join(dir,'CMakeLists.txt'),body);
        if (lang==='makefile') writeFileSync(join(dir,'Makefile'),body);
        if (id==='P109' && lang==='text') writeFileSync(join(dir,'build.ninja'),body);
    }
    if (pick!=='--all') console.log('讲义',rel);
}
console.log('提取目录',pick==='--all'?out:join(out,pick));
