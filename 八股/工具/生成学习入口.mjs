// 从唯一课程清单与各日 unit.json 生成入口；不覆盖用户已经填写的新自测页。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.dirname(root);
const curriculum = JSON.parse(fs.readFileSync(path.join(root, '工具/课程清单.json'), 'utf8').replace(/^\uFEFF/, ''));
const interview = JSON.parse(fs.readFileSync(path.join(root,'工具/面经来源-2026-11-28.json'),'utf8'));
const write = (rel,s) => {const f=path.join(root,rel);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,s);};
function walk(d) {return fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]);}
const coreFiles = walk(path.join(root,'CS核心知识体系')).filter(f=>f.endsWith('.md'));
const core = id => coreFiles.find(f=>path.basename(f).startsWith(id+'_'));
const target = f => path.relative(root,f).split(path.sep).join('/');
function coreLinks(u,from) {return u.core.map(id=>{const f=core(id);return f?`[${id}](<${encodeURI(path.relative(path.join(root,from),f).split(path.sep).join('/'))}>)`:`${id}（未找到）`;}).join(' · ');}
const wl = (p,label=p) => `[[${p}|${label}]]`;
const quoted = s => s.split('\n').map(l=>'> '+l).join('\n');
const ym = d => d.slice(0, 7);
function groupConsecutive(items,keyFn){
 const groups=[];
 for(const item of items){
  const k=keyFn(item);
  if(!groups.length||groups[groups.length-1].key!==k)groups.push({key:k,items:[item]});
  else groups[groups.length-1].items.push(item);
 }
 return groups;
}
const monthGroups=groupConsecutive(curriculum.units,u=>ym(u.date));
const learnMonthHeading=Object.fromEntries(monthGroups.map(mg=>[mg.key,`${mg.key}（${mg.items[0].id}–${mg.items[mg.items.length-1].id}，共 ${mg.items.length} 课）`]));
const testMonthHeading=Object.fromEntries(monthGroups.map(mg=>[mg.key,`${mg.key}（${mg.items[0].id}–${mg.items[mg.items.length-1].id}，${mg.items.length*6} 题 + ${mg.items.length} 练习）`]));
let index = '# 题目索引：按课程顺序查找\n\n修订：2026-11-28。240 道检查题、40 个练习；题号采用 Dxx-Qxx / Dxx-EX。新学、巩固和复习是题型标签，不是掌握度。\n\n实际成绩只填写在每日 `八股测试/YYYY-MM/YYYY-MM-DD.md` 底部表格中，本索引仅作快速检索，不维护第二份成绩。\n\n| 题号 | 日期 | 类型 | 检查目标 |\n| --- | --- | --- | --- |\n';
let ledger = '# 知识点台账：沿依赖推进\n\n本表表示资料覆盖，不代表用户已学会。复习允许重复，不能为了凑“新题”引入缺少前置的高级机制。每个单元的直接前置是前一单元；首次阅读以示例能解释、练习能修改为验收。\n\n| 单元 | 日期 | 阶段与学习目标 | 系统教材主讲位置 |\n| --- | --- | --- | --- |\n';
let rows='';
for(const [i,u] of curriculum.units.entries()) {
 const month=ym(u.date);
 const unitFile=path.join(root,`学习/${month}/${u.date}/unit.json`);
 if(!fs.existsSync(unitFile)) throw Error(`尚缺 ${month}/${u.date}/unit.json；不能生成空壳入口`);
 const data=JSON.parse(fs.readFileSync(unitFile,'utf8').replace(/^\uFEFF/,''));
 if(data.questions.length!==6||!data.exercise?.answer) throw Error(`${u.id} 题数或练习不完整`);
 const previous=curriculum.units[i-1],next=curriculum.units[i+1];
 const sequence=`${previous?wl(`学习/学习导航/${ym(previous.date)}/${previous.date}-学习导航`,'上一课：'+previous.title):'起点：无需已有 C++ 项目经验'} · ${next?wl(`学习/学习导航/${ym(next.date)}/${next.date}-学习导航`,'下一课：'+next.title):'本轮课程结束：先做验收，再选进阶方向'}`;
 const examples=`学习/${month}/${u.date}/示例代码/demo`;
 const learn=`学习/${month}/${u.date}/01-学习任务`;
 const navPath=`学习/学习导航/${month}/${u.date}-学习导航`;
 const testPath=`八股测试/${month}/${u.date}`;
 const learnMocAnchor=`学习/00_学习进度总控台(MOC)#${learnMonthHeading[month]}`;
 const testMocAnchor=`八股测试/00_测试进度总控台(MOC)#${testMonthHeading[month]}`;
 const testFooter=`<!-- test-navigation-start -->\n---\n\n## 自测顺序与进度跳转\n\n- **上一节自测**：${previous?wl(`八股测试/${ym(previous.date)}/${previous.date}`,`${previous.id} ${previous.title}`):'起点：本轮首份自测'}\n- **下一节自测**：${next?wl(`八股测试/${ym(next.date)}/${next.date}`,`${next.id} ${next.title}`):'本轮 40 天自测全部完成'}\n- **进度打勾**：${wl(testMocAnchor,'返回测试进度总控台打勾')} · ${wl(learnMocAnchor,'学习进度总控台')} · ${wl(learn,'返回本课正文')} · [[题目索引]] · [[README|八股总入口]]\n<!-- test-navigation-end -->`;
 const src=(data.sources??[]).map(s=>`- [${s.title}](${s.url})：${s.use??'本课技术依据'}；${s.status??'技术依据'}${s.checked?'，核对记录 '+s.checked:''}。`).join('\n');
 const insp=interview.records.filter(r=>r.days.includes(u.day));
 const relevant=insp.length?insp.map(r=>`- 面经参照 [${r.id}：${r.title}](${r.url})；作者、时间、岗位、原文位置与原问/扩展边界统一见 [[工具/面经核验-2026-11-28|面经核验记录]]。具体条件和六道检查题由本库编写。`).join('\n'):'本课以工程教学训练为主，未给六道检查题逐一宣称公司原题。真实面经对照见 [[工具/面经核验-2026-11-28|面经核验记录]]。';
 let test=`---\ndate: ${u.date}\nrevised: 2026-11-28\nunit: ${u.id}\nquestions: 6\nexercises: 1\nstudy_status: 未自测\n---\n\n# ${u.date} · ${u.id} ${u.title}\n\n${wl(navPath,'先读学习导航')} · ${wl(learn,'学习正文')} · [[题目索引]]\n\n${sequence}\n\n这是 2026-11-28 重写的课程位置，不是历史日期的真实发布记录；补写不表示已学会。六题允许复习，先学后答，分数留空。学习约 45–60 分钟是起始预算，复杂课可分次完成。\n\n## 题型出处与技术依据\n\n检查题均为教学自编。原帖只决定可参考的考点，答案依据另列。\n\n${relevant}\n\n${src}\n\n`;
 data.questions.forEach((q,n)=>{const id=`${u.id}-Q${String(n+1).padStart(2,'0')}`;test+=`## ${id} · ${q.kind}\n\n> [!question] 检查 ${n+1}/6\n${quoted(q.question)}\n\n> [!tip]- 回答后核对\n${quoted(q.answer)}\n\n- [ ] 能独立回答，并说明适用边界。\n\n`;index+=`| ${id} | ${u.date} | ${q.kind} | ${wl(`${testPath}#${id} · ${q.kind}`,q.question.replaceAll('|','/').replaceAll('\n',' ')).replaceAll('|','\\|')} |\n`;});
 test+=`## ${u.id}-EX · 动手练习\n\n> [!question] 一个练习\n${quoted(data.exercise.question)}\n\n> [!tip]- 参考方法与验收\n${quoted(data.exercise.answer)}\n\n代码入口：${wl(examples,'详细注释源码阅读版')}。完成原例后必须做题目要求的修改，原例运行通过不能当作练习已完成。\n\n## 自测记录\n\n| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |\n| --- | --- | --- | --- |\n${[1,2,3,4,5,6].map(n=>`| ${u.id}-Q${String(n).padStart(2,'0')} |  |  |  |`).join('\n')}\n| ${u.id}-EX |  |  |  |\n\n0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。按实际学习日后 1、3、7、14、30 天任选薄弱题复习；日期只是建议，不预填完成。若前置未过关，先返回上一课。\n\n${testFooter}\n`;
 const testRel=`${testPath}.md`,existing=path.join(root,testRel);
 // 不清空已填写的测试记录；仅在新建或迁移旧链接时写入。
 if(!fs.existsSync(existing)||!fs.readFileSync(existing,'utf8').replaceAll('\r\n','\n').includes(`unit: ${u.id}\n`)) write(testRel,test);
 else {
  const prev=fs.readFileSync(existing,'utf8').replaceAll('\r\n','\n');
  let updated=prev
   .replaceAll('[[面经核验-2026-11-28]]','[[工具/面经核验-2026-11-28|面经核验记录]]')
   .replace(/学习\/学习导航\/(?!\d{4}-\d{2}\/)((2026-\d{2})-\d{2})-学习导航/g,'学习/学习导航/$2/$1-学习导航')
   .replace(/学习\/(?!学习导航\/|\d{4}-\d{2}\/)((2026-\d{2})-\d{2})\//g,'学习/$2/$1/')
   .replace(/八股测试\/(?!\d{4}-\d{2}\/)((2026-\d{2})-\d{2})/g,'八股测试/$2/$1')
   .replace(/<!-- test-navigation-start -->[\s\S]*?<!-- test-navigation-end -->/g,'').trimEnd();
  updated+=`\n\n${testFooter}\n`;
  if(updated!==prev) write(testRel,updated);
 }
 const nav=`---\ndate: ${u.date}\nrevised: 2026-11-28\nunit: ${u.id}\nstatus: 待学习\n---\n\n# ${u.id} · ${u.title}\n\n[[README|总入口]] · ${wl(learnMocAnchor,'学习进度打勾')} · ${wl(testMocAnchor,'测试进度打勾')} · ${wl(testPath,'六道检查题与练习')}\n\n${sequence}\n\n阶段：${u.stage}。先修：${previous?wl(`学习/学习导航/${ym(previous.date)}/${previous.date}-学习导航`,previous.id+' '+previous.title):'能打开终端和编辑文本即可'}。\n\n1. 阅读 ${wl(learn,'学习任务')}（含图解、内嵌代码与执行表），弄清问题与边界。\n2. 打开 ${wl(examples,'完整注释源码')} 并编译运行，再按练习要求做一次修改验证。\n3. 回到测试页独立回答 6 道检查题（先作答再展开提示），记录卡点与 0–3 分。\n\n教材补读：${coreLinks(u,`学习/学习导航/${month}`)}。遇到高阶扩展只读本课相关段落，不要求整篇学完。\n\n本课于 2026-11-28 修订。日期仅代表课程序号（D01–D40），已生成不等于已学习。\n`;
 write(`${navPath}.md`,nav);
 const bodyFile=path.join(root,learn+'.md');
 if(fs.existsSync(bodyFile)){
  let body=fs.readFileSync(bodyFile,'utf8');
  body=body.replace(/<!-- course-navigation-start -->[\s\S]*?<!-- course-navigation-end -->/g,'').trimEnd();
  body=body.replace(/<!-- verification-start -->[\s\S]*?<!-- verification-end -->/g,`实际运行与验证范围见 ${wl(`学习/${month}/${u.date}/示例验证`,'本课验证记录')}。`);
  body+=`\n\n<!-- course-navigation-start -->\n---\n\n## 学习顺序与进度跳转\n\n- **上一课**：${previous?wl(`学习/${ym(previous.date)}/${previous.date}/01-学习任务`,`${previous.id} ${previous.title}`):'起点：无需已有 C++ 项目经验'}\n- **下一课**：${next?wl(`学习/${ym(next.date)}/${next.date}/01-学习任务`,`${next.id} ${next.title}`):'本轮课程结束：先做验收，再选进阶方向'}\n- **进度打勾**：${wl(learnMocAnchor,'返回学习进度总控台打勾')} · ${wl(testMocAnchor,'测试进度总控台')} · [[README|八股总入口]]\n- **本课配套**：${wl(navPath,'本课导航')} · ${wl(testPath,'六道检查题与折叠练习答案')} · ${wl(examples,'源码阅读版')} · ${wl(`学习/${month}/${u.date}/示例验证`,'实际验证范围')}\n\n教材补读：${coreLinks(u,`学习/${month}/${u.date}`)}。只读本课需要的段落，其他作为后续扩展。\n<!-- course-navigation-end -->\n`;
  fs.writeFileSync(bodyFile,body);
 }
 index+=`| ${u.id}-EX | ${u.date} | 练习 | ${wl(`${testPath}#${u.id}-EX · 动手练习`,'动手验收').replaceAll('|','\\|')} |\n`;
 ledger+=`| ${u.id} | ${u.date} | ${wl(learn,u.stage+'：'+u.title).replaceAll('|','\\|')} | ${coreLinks(u,'.')} |\n`;
 rows+=`| ${u.date} | ${u.id} | ${wl(navPath,u.title).replaceAll('|','\\|')} | ${wl(testPath,'6 题＋1 练习').replaceAll('|','\\|')} |\n`;
}
function readChecked(rel) {
 const f=path.join(root,rel),done=new Set();
 if(!fs.existsSync(f))return done;
 for(const m of fs.readFileSync(f,'utf8').matchAll(/^\s*-\s*\[[xX]\]\s*.*?\*\*(D\d{2})\*\*/gm))done.add(m[1]);
 return done;
}
function buildStageOverview(units,formatCount,extra){
 const stages=groupConsecutive(units,u=>u.stage);
 return stages.map(g=>{
  const first=g.items[0],last=g.items[g.items.length-1];
  return `| ${g.key} | ${first.id}–${last.id} | ${first.date} ～ ${last.date} | ${formatCount(g.items.length)} | ${extra(g.key)} |`;
 }).join('\n');
}
function buildMonthlyChecklist(units,checkedSet,headingMap,renderItem){
 return groupConsecutive(units,u=>ym(u.date)).map(mg=>{
  const stageBlocks=groupConsecutive(mg.items,u=>u.stage).map(sg=>{
   const sFirst=sg.items[0],sLast=sg.items[sg.items.length-1];
   const items=sg.items.map(u=>`  - [${checkedSet.has(u.id)?'x':' '}] ${renderItem(u)}`).join('\n');
   return `- **${sg.key}（${sFirst.id}–${sLast.id}）**\n${items}`;
  }).join('\n');
  return `### ${headingMap[mg.key]}\n${stageBlocks}`;
 }).join('\n\n');
}
const stageNotes={
 '语言与对象':'编译、函数、容器、类与 RAII，交付对象/资源管理练习',
 '容器与工程起步':'按操作选容器、算法、多文件拆分、CMake 与测试调试',
 'Linux与并发':'Git、Linux 进程/FD、mutex、条件变量、future 与原子入门',
 '网络与数据':'消息分帧、TCP 收发、事件循环、超时背压、SQL 与恢复边界',
 '综合工程':'局部性测量、模块化、故障注入、CI 打包、幂等回放与项目验收',
};
const learnChecked=readChecked('学习/00_学习进度总控台(MOC).md');
const testChecked=readChecked('八股测试/00_测试进度总控台(MOC).md');
const learnMoc=`---
id: LEARN-MOC-00
title: "40 天 C++ 连续学习进度总控台（MOC）"
aliases:
  - "学习进度总控台"
  - "40天学习打卡"
status: active
tags:
  - MOC
  - 学习进度
  - 每日学习
---

# LEARN-MOC-00：40 天 C++ 连续学习进度总控台（MOC）

> [!abstract] 🧭 使用方式
> - **每日学习打卡**：学完当天的 \`01-学习任务.md\`、编译运行 \`示例代码/demo.cpp\` 并完成文末动手改写练习后，直接在下方对应条目点勾 \`- [ ]\` 记录进度。
> - **打勾只表示你的学习进度，不替代技术核验**；重新运行 \`生成学习入口.mjs\` 会保留此处已勾选的 \`[x]\` 状态。
> - **配套入口**：[[README|八股总入口]] · [[八股测试/00_测试进度总控台(MOC)|八股测试进度总控台]] · [[学习/学习导航/README|40 天学习导航表]] · [[课程路线]] · [[CS核心知识体系/00_全局导航与学习路线/00_学习总控台(MOC)|CS 核心知识体系总控台]]

---

## 📊 阶段总览（共 ${curriculum.units.length} 课，按知识依赖推进）

| 阶段 | 单元范围 | 课程日期 | 课数 | 阶段目标与产出 |
| --- | --- | --- | ---: | --- |
${buildStageOverview(curriculum.units,n=>`${n} 课`,k=>stageNotes[k]??'')}

---

## 📅 按月份与阶段打卡（D01–D40）

${buildMonthlyChecklist(curriculum.units,learnChecked,learnMonthHeading,u=>`\`${u.date}\` · **${u.id}** ${wl(`学习/${ym(u.date)}/${u.date}/01-学习任务`,u.title)}（${wl(`学习/学习导航/${ym(u.date)}/${u.date}-学习导航`,'导航')} · ${wl(`学习/${ym(u.date)}/${u.date}/示例代码/demo`,'源码')} · ${wl(`八股测试/${ym(u.date)}/${u.date}`,'自测')}）`)}
`;
const testMoc=`---
id: TEST-MOC-00
title: "40 天八股自测进度总控台（MOC）"
aliases:
  - "测试进度总控台"
  - "八股自测打卡"
status: active
tags:
  - MOC
  - 自测进度
  - 八股测试
---

# TEST-MOC-00：40 天八股自测进度总控台（MOC）

> [!abstract] 🧭 使用方式
> - **先学后测**：独立完成当天 6 道检查题（先作答再展开提示核对）与 1 个动手练习，并在该测试页底部表格填写真实得分（0–3 分）后，在此处点勾 \`- [ ]\`。
> - **间隔复习建议**：完成首轮自测后，可按实际学习日后 1、3、7、14、30 天挑选低分薄弱题复测；重新运行 \`生成学习入口.mjs\` 会保留此处已勾选的 \`[x]\` 状态。
> - **配套入口**：[[README|八股总入口]] · [[学习/00_学习进度总控台(MOC)|学习进度总控台]] · [[题目索引|240 题总索引]] · [[知识点台账]] · [[CS核心知识体系/00_全局导航与学习路线/00_学习总控台(MOC)|CS 核心知识体系总控台]]

---

## 📊 阶段总览（共 ${curriculum.units.length * 6} 题 + ${curriculum.units.length} 练习）

| 阶段 | 单元范围 | 课程日期 | 题量 | 阶段验收重点 |
| --- | --- | --- | ---: | --- |
${buildStageOverview(curriculum.units,n=>`${n*6} 题 + ${n} 练习`,k=>stageNotes[k]??'')}

---

## 📝 按月份与阶段自测打卡（D01–D40）

${buildMonthlyChecklist(curriculum.units,testChecked,testMonthHeading,u=>`\`${u.date}\` · **${u.id}** ${wl(`八股测试/${ym(u.date)}/${u.date}`,u.title)} — 6 题 + 1 练习（${wl(`学习/${ym(u.date)}/${u.date}/01-学习任务`,'对应正文')}）`)}
`;
write('学习/00_学习进度总控台(MOC).md',learnMoc);
write('八股测试/00_测试进度总控台(MOC).md',testMoc);
write('题目索引.md',index);write('知识点台账.md',ledger);
write('学习/学习导航/README.md',`# 四十天连续学习导航\n\n[[README|八股总入口]] · [[学习/00_学习进度总控台(MOC)|学习进度打卡]] · [[八股测试/00_测试进度总控台(MOC)|测试进度打卡]] · [[题目索引]] · [[课程路线]]\n\n按 D01→D40 顺序读，不需要追赶日历。所有日期只是课程编号。\n\n| 课程日期 | 单元 | 连续学习任务 | 检查 |\n| --- | --- | --- | --- |\n${rows}`);
write('README.md',`# 八股｜C++ 每日学习与自测（D01–D40）\n\n这里是一套**按知识依赖排列的 40 天 C++ 每日训练营**（对应 \`2026-10-20\` 至 \`2026-11-28\`）：每天学透 1 个核心主题，看懂图解与代码，再回答 6 道自测题和 1 个动手改写练习。整个 \`八股/\` 目录现已是一个**自包含的 Obsidian 笔记库（Vault）**，系统教材与项目工程也已收拢到 \`CS核心知识体系/\` 中。\n\n> [!tip] 🧭 第一次打开不知道看哪？记住这三步\n> 1. **从头按顺序学**：首次学习请直接点进 ${wl('学习/学习导航/2026-10/2026-10-20-学习导航','D01 从源码到程序')}（日期只是课程编号，不要求按现实日历追赶）。\n> 2. **每天三件事（约 45–60 分钟）**：\n>    - **看正文**：打开当天的 \`01-学习任务.md\`，结合 **Mermaid 图解 + 内嵌代码 + 状态表**理解机制。\n>    - **跑代码**：把 \`示例代码/demo.cpp\` 编译跑通，再按文末要求**亲手改一处功能**并验证结果。\n>    - **做自测**：打开对应的 \`八股测试/YYYY-MM/YYYY-MM-DD.md\`，先自己回答 6 题再展开提示核对，在末尾表格填真实得分（0–3 分）。\n> 3. **遇到卡点才翻系统教材**：本目录正文已足够独立完成当天任务；需要深究原理或做综合工程时，再点正文末尾的 [CS 核心知识体系](CS核心知识体系/README.md) 与 [项目开发与工程闭环](CS核心知识体系/10_项目开发与工程闭环/README.md) 链接。\n\n## 目录里都有什么（已整理清爽）\n\n| 路径 | 用途 | 你平时需要点开吗？ |\n| --- | --- | --- |\n| \`学习/YYYY-MM/YYYY-MM-DD/\` | 每天的正文（图解+代码）、可编译 \`demo.cpp\` 与本地 \`示例验证.md\`（[[学习/00_学习进度总控台(MOC)|学习进度打卡]]） | **每天必看** |\n| \`八股测试/YYYY-MM/YYYY-MM-DD.md\` | 每天 6 道检查题 + 1 个动手练习 + 自测打分表（[[八股测试/00_测试进度总控台(MOC)|测试进度打卡]]） | **每天必测** |\n| \`学习/学习导航/YYYY-MM/\` | 按月份整理的每日顺序清单（[[学习/学习导航/README|40 天总课表]]） | 跳转下一课时看 |\n| \`CS核心知识体系/\` | 系统教材（[全局总控台](CS核心知识体系/00_全局导航与学习路线/00_学习总控台(MOC).md)）与 [项目开发与工程闭环](CS核心知识体系/10_项目开发与工程闭环/README.md) | 深挖/做项目时看 |\n| \`课程路线.md\` / \`题目索引.md\` / \`知识点台账.md\` | [[课程路线]]、[[题目索引|240 题目录]]、[[知识点台账|教材映射]] | 查漏/复习时看 |\n| \`工具/\` | 生成器、校验脚本、[[工具/验证报告|示例编译报告]]、[[工具/面经核验-2026-11-28|面经核验]] 与清单 JSON | 维护用，学习无需点开 |\n\n> [!note] 与 \`CS核心知识体系\` 的配合方式\n> - **\`学习/\` 与 \`八股测试/\`**＝ **每日任务 + 精简图文讲解 + 刷题自测本**，保证每天能学完、能跑通、能检验。\n> - **\`CS核心知识体系/\`**＝ **完整参考书 + 工程项目实战**，讲全貌、讲底层，做完 D01–D16 后可同步配合 [10_项目开发与工程闭环](CS核心知识体系/10_项目开发与工程闭环/README.md) 动手做完整工程。\n\n## 40 天课程总表（按依赖推进）\n\n| 课程日期 | 单元 | 学习导航 | 自测检查 |\n| --- | --- | --- | --- |\n${rows}\n## 维护与校验命令\n\n在仓库根目录 \`d:\\Summary_of_Notes\` 执行：\n\n\`\`\`powershell\nnode 八股/工具/校验学习体系.mjs\nnode 八股/工具/校验核心知识体系.mjs\nnode 八股/工具/验证示例.mjs\nnode 八股/工具/生成学习入口.mjs\n\`\`\`\n`);
console.log(`已生成 ${curriculum.units.length} 份导航与索引；已存在的新自测记录保留。`);
