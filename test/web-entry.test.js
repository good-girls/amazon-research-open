import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const exec=promisify(execFile);
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

test('installed current symlink invokes the real Web entry point for help and initialization',{skip:process.platform==='win32'?'Directory symlink permissions vary on Windows':false},async()=>{
  const work=await fs.mkdtemp(path.join(os.tmpdir(),'amazon-web-entry-'));
  try {
    const current=path.join(work,'current');await fs.symlink(root,current,'dir');
    const entry=path.join(current,'src/web-server.js');
    const help=await exec(process.execPath,[entry,'--help'],{timeout:10000});assert.match(help.stdout,/Amazon Research Open WebUI/);assert.match(help.stdout,/--init/);
    const env={...process.env,AMAZON_RESEARCH_WEB_PASSWORD:'Synthetic-entry-test-2946',AMAZON_RESEARCH_DATA_DIR:path.join(work,'data')};
    const initialized=await exec(process.execPath,[entry,'--init'],{env,timeout:10000});assert.match(initialized.stdout,/登录配置已初始化/);
    const repeated=await exec(process.execPath,[entry,'--init'],{env:{...env,AMAZON_RESEARCH_WEB_PASSWORD:''},timeout:10000});assert.match(repeated.stdout,/使用已保存的登录口令/);
  }finally{await fs.rm(work,{recursive:true,force:true});}
});
