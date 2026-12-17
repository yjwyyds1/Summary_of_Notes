// 结构验证不代替人工评估教学质量，也不证明并发代码没有数据竞争。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const j=JSON.parse(fs.readFileSync(path.join(root,'工具/课程清单.json'),'utf8').replace(/^\uFEFF/,''));
const errors=[];let mirrors=0,links=0,diagrams=0,inlineCodes=0;
if(j.units.length!==40)errors.push('课表必须覆盖40个连续单元');
function read(rel) {const p=path.join(root,rel);if(!fs.existsSync(p)){errors.push(`缺文件 ${rel}`);return '';}return fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'').replaceAll('\r\n','\n');}
const markdown=[];
const ym=d=>d.slice(0,7);
for(const [i,u] of j.units.entries()) {
 const expected=new Date(Date.UTC(2026,9,20+i)).toISOString().slice(0,10);
 if(u.date!==expected||u.day!==i+1)errors.push(`${u.id} 日期不连续`);
 const base=`学习/${ym(u.date)}/${u.date}/`;
 let unit;try{unit=JSON.parse(read(base+'unit.json'));}catch(e){errors.push(`${u.id} JSON错误 ${e.message}`);continue;}
 if(unit.date!==u.date||unit.questions?.length!==6) errors.push(`${u.id} 日期或题数错误`);
 for(const q of unit.questions??[])if(!['新学','巩固','复习'].includes(q.kind)||!q.question||q.answer?.length<25)errors.push(`${u.id} 检查题字段不足`);
 if(!unit.exercise?.question||unit.exercise?.answer?.length<30)errors.push(`${u.id} 缺练习或具体答案`);
 if(!unit.sources?.length||unit.sources.some(s=>!/^https:\/\//.test(s.url)))errors.push(`${u.id} 缺可访问技术出处`);
 const body=read(base+'01-学习任务.md');if(body.length<1200)errors.push(`${u.id} 正文过短，需人工检查（${body.length}字符）`);
 if(!/```mermaid\n[\s\S]*?\n```/.test(body))errors.push(`${u.id} 缺 Mermaid 图解`);else diagrams++;
 if(!/```(?:cpp|c\+\+|cmake|bash|powershell|text)\n[\s\S]*?\n```/.test(body))errors.push(`${u.id} 缺内嵌代码块`);else inlineCodes++;
 const cpp=read(base+'示例代码/demo.cpp'),md=read(base+'示例代码/demo.md');
 const blocks=[...md.matchAll(/```(?:cpp|c\+\+)\n([\s\S]*?)\n```/g)].map(m=>m[1].trimEnd());
 if(!blocks.includes(cpp.trimEnd()))errors.push(`${u.id} 源码与阅读版不一致`);else mirrors++;
 const testRel=`八股测试/${ym(u.date)}/${u.date}.md`;
 const test=read(testRel);
 for(const q of unit.questions??[])if(!test.includes(q.question)||!test.includes(q.answer.split('\n')[0]))errors.push(`${u.id} unit.json 与测试题内容不一致；需人工同步并保留成绩`);
 if((test.match(/^## D\d+-Q\d+ · /gm)??[]).length!==6) errors.push(`${u.id} 测试页不是六题`);
 if((test.match(/^## D\d+-EX · /gm)??[]).length!==1) errors.push(`${u.id} 测试页练习数量错误`);
 read(base+'示例验证.md');
 markdown.push([path.join(root,base+'01-学习任务.md'),body],[path.join(root,base+'示例代码/demo.md'),md],[path.join(root,testRel),test]);
 const nav=`学习/学习导航/${ym(u.date)}/${u.date}-学习导航.md`;markdown.push([path.join(root,nav),read(nav)]);
}
for(const rel of ['README.md','课程路线.md','题目索引.md','知识点台账.md','工具/面经核验-2026-11-28.md','工具/验证报告.md','学习/学习导航/README.md','学习/00_学习进度总控台(MOC).md','八股测试/00_测试进度总控台(MOC).md'])markdown.push([path.join(root,rel),read(rel)]);
const exists=p=>fs.existsSync(p)||fs.existsSync(p+'.md');
for(const [f,raw]of markdown){
 const md=raw.replace(/```[\s\S]*?```/g,'').replace(/`[^`\n]*`/g,'');
 for(const m of md.matchAll(/\[\[([^\]]+)\]\]/g)){
  const p=m[1].split(/(?<!\\)\|/)[0].replace(/\\\|.*/,'').split('#')[0].trim();
  if(!p)continue;links++;if(!exists(path.join(root,p)))errors.push(`${path.relative(root,f)} 双链目标缺失 ${p}`);
 }
 for(const m of md.matchAll(/(?<!!)\[[^\]\n]+\]\((<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)/g)){
  let p=m[1];if(/^(https?:|#|mailto:)/.test(p))continue;
  p=p.replace(/^<|>$/g,'').split('#')[0];if(!p)continue;links++;
  try{p=decodeURI(p);}catch{}
  if(!exists(path.resolve(path.dirname(f),p)))errors.push(`${path.relative(root,f)} Markdown目标缺失 ${p}`);
 }
}
const result={checked:'2026-11-28',units:j.units.length,questions:j.units.length*6,exercises:j.units.length,mirrors,diagrams,inlineCodes,links,errors};
console.log(JSON.stringify(result,null,2));
if(errors.length)process.exitCode=1;
