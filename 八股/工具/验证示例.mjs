// 每次将编译产物放入系统临时目录；只编译执行本轮独立安全 demo。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const j=JSON.parse(fs.readFileSync(path.join(root,'工具/课程清单.json'),'utf8').replace(/^\uFEFF/,''));
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cpp-learning-'));
const compiler=process.env.CXX??'g++';
const version=(spawnSync(compiler,['--version'],{encoding:'utf8'}).stdout?.split('\n')[0]??'未取得版本').replace(/\r/g,'').trim();
const repo=path.dirname(root);
const prjDir=path.join(root,'CS核心知识体系/10_项目开发与工程闭环/实验工程');
const results=[];
const ym=d=>d.slice(0,7);
for(const u of j.units){
 const base=path.join(root,'学习',ym(u.date),u.date),file=path.join(base,'示例代码/demo.cpp');
 if(!fs.existsSync(file)){results.push({id:u.id,status:'缺文件'});continue;}
 const unit=JSON.parse(fs.readFileSync(path.join(base,'unit.json'),'utf8').replace(/^\uFEFF/,''));
 const standard=unit.cpp_standard??'c++17';
 const exe=path.join(tmp,u.id+(process.platform==='win32'?'.exe':''));
 const flags=[`-std=${standard.replace('C++','c++')}`,'-O0','-g','-Wall','-Wextra','-Wpedantic','-pthread',file,'-o',exe];
 const c=spawnSync(compiler,flags,{encoding:'utf8',timeout:45000});
 let run=null,extraNote='';
 if(c.status===0){
  const acceptFile=path.join(base,'验收输入.txt');
  if(u.id==='D40'&&fs.existsSync(acceptFile)&&fs.existsSync(path.join(prjDir,'src/cli.cpp'))){
   const cliExe=path.join(tmp,'kv_cli'+(process.platform==='win32'?'.exe':''));
   const cliBuild=spawnSync(compiler,['-std=c++17','-O2','-Wall','-Wextra','-Wpedantic','-I'+path.join(prjDir,'include'),path.join(prjDir,'src/kv.cpp'),path.join(prjDir,'src/config.cpp'),path.join(prjDir,'src/cli.cpp'),'-o',cliExe],{encoding:'utf8',timeout:45000});
   const acceptInput=fs.readFileSync(acceptFile,'utf8');
   const cliRun=cliBuild.status===0?spawnSync(cliExe,['--cap','2','--history','16','--log-level','error'],{input:acceptInput,encoding:'utf8',timeout:15000}):null;
   const emptyRun=spawnSync(exe,[],{input:'',encoding:'utf8',timeout:15000});
   run=cliBuild.status===0&&cliRun?.status===1?spawnSync(exe,[],{input:cliRun.stdout,encoding:'utf8',timeout:15000}):{status:1,stdout:'',stderr:`kv_cli构建/运行异常(build=${cliBuild.status}, cli=${cliRun?.status})`,error:null};
   if(emptyRun.status!==1){run={status:1,stdout:run.stdout,stderr:(run.stderr||'')+' 空stdin未按预期返回1',error:null};}
   extraNote=`（由临时编译的实验工程 kv_cli 执行 验收输入.txt，CLI退出码 ${cliRun?.status}，再将stdout送入D40；另验证空stdin退出码 ${emptyRun.status}）`;
  }else{
   run=spawnSync(exe,[],{encoding:'utf8',timeout:15000});
  }
 }
 const passed=c.status===0&&run?.status===0;
 const r={id:u.id,date:u.date,status:passed?'通过':'失败',compile_exit:c.status,run_exit:run?.status??null,stderr:c.stderr||c.error?.message||'',output:run?.stdout??'',run_error:run?.stderr||run?.error?.message||''};results.push(r);
 unit.verification={...unit.verification,status:passed?'编译运行通过':'验证失败',checked:'2026-11-28',compiler:version,platform:process.platform,compile_exit:r.compile_exit,run_exit:r.run_exit,command:`${compiler} -std=${standard} -O0 -g -Wall -Wextra -Wpedantic -pthread demo.cpp -o <系统临时目录>/${u.id}`};
 fs.writeFileSync(path.join(base,'unit.json'),JSON.stringify(unit,null,2)+'\n');
 const note=`# ${u.id} 示例验证\n\n实际验证日期：2026-11-28。环境：${process.platform}/${process.arch}，${version}。\n\n编译：\n\n\`\`\`text\n${compiler} -std=${standard} -O0 -g -Wall -Wextra -Wpedantic -pthread 示例代码/demo.cpp -o <系统临时目录>/${u.id}\n\`\`\`\n\n结果：${r.status}；编译退出码 ${r.compile_exit}；运行退出码 ${r.run_exit}。${extraNote}\n\n\`\`\`text\n${r.output}${r.stderr}${r.run_error}\n\`\`\`\n\n范围：只验证本课保存的安全 demo。网络、文件同步、SQL 等若为机制模型，其运行不等于真实 socket/掉电/数据库实验通过；正文中的 Linux 命令未由本次 Windows demo 自动验证。正常执行不证明无 UB、无数据竞争或任意输入都正确。练习变式仍需学习者自己完成并测试。\n`;
 fs.writeFileSync(path.join(base,'示例验证.md'),note);
 console.log(`${u.id} ${r.status}`);
}
const all=results.every(r=>r.status==='通过')&&results.length===40;
fs.writeFileSync(path.join(root,'工具/验证结果.json'),JSON.stringify({checked:'2026-11-28',compiler:version,platform:process.platform,results},null,2)+'\n');
fs.writeFileSync(path.join(root,'工具/验证报告.md'),`# 四十天课程验证报告\n\n执行日期：2026-11-28。${version}，${process.platform}/${process.arch}。\n\n独立示例：${results.filter(r=>r.status==='通过').length}/${results.length} 编译运行通过。完整编译参数、输出及范围见各课《示例验证》，机器可读记录见 \`工具/验证结果.json\`。\n\n结构校验另运行 \`node 八股/工具/校验学习体系.mjs\`，覆盖日期、题数、练习、源码镜像、图解/代码和当前入口链接；不把结构通过视为教学质量或完整技术审查。\n\n| 单元 | 日期 | 编译退出码 | 运行退出码 | 结果 |\n| --- | --- | --- | --- | --- |\n${results.map(r=>`| ${r.id} | ${r.date??''} | ${r.compile_exit??''} | ${r.run_exit??''} | ${r.status} |`).join('\n')}\n\n## 未由上述检查证明的内容\n\n- 教材中所有历史 149 课没有被整体重新实测，本轮定点修订范围见核心教材说明。\n- Linux/POSIX 真机网络、磁盘掉电恢复、数据库引擎不是跨平台 demo 的验证内容。\n- 编译通过不证明无 UB；一次或多次并发测试通过不证明没有数据竞争。\n- 本报告不填写用户自测成绩，不声称已经学会。\n`);
if(!all)process.exitCode=1;
