// 检查系统教材导航及本轮工程文件链接；正文技术结论仍需人工审阅。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const root=path.join(repo,'八股/CS核心知识体系');
function walk(d){return fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()&&!['build','.git'].includes(e.name)?walk(path.join(d,e.name)):e.isFile()?[path.join(d,e.name)]:[]);}
const all=walk(root),docs=all.filter(f=>f.endsWith('.md'));
const names=new Set(docs.flatMap(f=>[path.basename(f,'.md'),path.basename(f)]));
const errors=[];let links=0,mirrors=0;
const exists=p=>fs.existsSync(p)||fs.existsSync(p+'.md');
for(const f of docs){
 let s=fs.readFileSync(f,'utf8').replaceAll('\r\n','\n');
 const alias=s.match(/aliases:\n([\s\S]*?)(?=^\S|\n---)/m)?.[1]??'';
 for(const m of alias.matchAll(/^\s+-\s+["']?([^"'\n]+)["']?\s*$/gm))names.add(m[1].trim());
}
for(const f of docs){
 const s=fs.readFileSync(f,'utf8').replaceAll('\r\n','\n').replace(/```[\s\S]*?```/g,'').replace(/`[^`\n]*`/g,'');
 for(const m of s.matchAll(/\[\[([^\]\n]+)\]\]/g)){
  const p=m[1].split('|')[0].replace(/\\$/,'').split('#')[0].trim();if(!p)continue;
  links++;if(names.has(p)||exists(path.resolve(path.dirname(f),p))||exists(path.join(root,p))||exists(path.join(repo,'八股',p)))continue;
  errors.push(`${path.relative(root,f)} 双链缺目标：${p}`);
 }
 for(const m of s.matchAll(/(?<!!)\[[^\]\n]+\]\((<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)/g)){
  let p=m[1];if(/^(https?:|#|mailto:)/.test(p))continue;
  p=p.replace(/^<|>$/g,'').split('#')[0];try{p=decodeURI(p);}catch{}if(!p)continue;
  if(!p.includes('/')&&!/\.(md|cpp|hpp|h|json|ps1|yml|yaml|sh)$/.test(p))continue;
  links++;if(!exists(path.resolve(path.dirname(f),p)))errors.push(`${path.relative(root,f)} Markdown缺目标：${p}`);
 }
}
for(const f of all.filter(f=>/\.(cpp|hpp|h)$/.test(f))){
 const md=f.replace(/\.[^.]+$/,'.md');
 // 新增工程要求源码逐字镜像；历史资料只含内嵌代码，不作额外范围假设。
 if(!f.includes('10_项目开发与工程闭环'))continue;
 if(!fs.existsSync(md)){errors.push('缺源码阅读版 '+path.relative(root,f));continue;}
 const source=fs.readFileSync(f,'utf8').replaceAll('\r\n','\n').trimEnd();
 const blocks=[...fs.readFileSync(md,'utf8').replaceAll('\r\n','\n').matchAll(/```(?:cpp|c\+\+)\n([\s\S]*?)\n```/g)].map(m=>m[1].trimEnd());
 if(!blocks.includes(source))errors.push('源码阅读版不一致 '+path.relative(root,f));else mirrors++;
}
console.log(JSON.stringify({docs:docs.length,links,mirrors,errors},null,2));if(errors.length)process.exitCode=1;
