#!/usr/bin/env node
/** Build reproducible source and Linux self-extracting releases without private data. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const SOURCE_ITEMS=['package.json','package-lock.json','README.md','LICENSE','mcp.example.json','src','web','browser','skills','examples','docs','test','scripts','Dockerfile','compose.yaml','.dockerignore','.env.example'];
const SHA=data=>createHash('sha256').update(data).digest('hex');
const FORBIDDEN=new Set(['.git','.data','.artifacts','reports','.env','web-auth.json','research.sqlite','research.sqlite-wal','research.sqlite-shm']);

async function collect(items,{dependencies=false}={}) {
  const result=[];
  async function walk(relative) {
    const absolute=path.join(ROOT,relative);const info=await fs.lstat(absolute);
    if(info.isSymbolicLink()) throw new Error(`发行包不允许符号链接：${relative}`);
    if(info.isDirectory()) {
      const children=(await fs.readdir(absolute)).sort();
      for(const name of children) {
        if(FORBIDDEN.has(name) || name==='.DS_Store' || (dependencies && (name==='.bin'||name==='.package-lock.json'))) continue;
        await walk(path.join(relative,name));
      }
      return;
    }
    if(!info.isFile()) throw new Error(`发行包仅允许普通文件：${relative}`);
    if(/\.(?:sqlite(?:-wal|-shm)?|log|tmp)$/i.test(relative)) throw new Error(`意外的运行数据：${relative}`);
    if(dependencies && /\.(?:node|exe|dll|so|dylib)$/i.test(relative)) throw new Error(`发行依赖必须跨平台且无本机扩展：${relative}`);
    result.push({relative:relative.split(path.sep).join('/'),data:await fs.readFile(absolute),mode:/\.sh$/.test(relative)||/^src\/(?:cli|server|web-server)\.js$/.test(relative)?0o755:0o644});
  }
  for(const item of items) await walk(item);
  return result;
}
function putString(header,value,offset,length) {
  const encoded=Buffer.from(value);if(encoded.length>length) throw new Error(`Tar 字段过长：${value}`);encoded.copy(header,offset);
}
function putOctal(header,value,offset,length) {putString(header,value.toString(8).padStart(length-1,'0')+'\0',offset,length);}
export function makeTar(files,prefix='') {
  const parts=[];
  for(const file of files) {
    const full=prefix+file.relative;let name=full,prefixField='';
    if(Buffer.byteLength(name)>100) {
      let split=full.lastIndexOf('/');
      while(split>0) {
        if(Buffer.byteLength(full.slice(split+1))<=100 && Buffer.byteLength(full.slice(0,split))<=155) break;
        split=full.lastIndexOf('/',split-1);
      }
      if(split<1) throw new Error(`Tar 路径过长：${full}`);
      name=full.slice(split+1);prefixField=full.slice(0,split);
    }
    const header=Buffer.alloc(512);
    putString(header,name,0,100);putOctal(header,file.mode??0o644,100,8);putOctal(header,0,108,8);putOctal(header,0,116,8);
    putOctal(header,file.data.length,124,12);putOctal(header,0,136,12);header.fill(32,148,156);header[156]=48;
    putString(header,'ustar\0',257,6);putString(header,'00',263,2);putString(header,prefixField,345,155);
    const checksum=header.reduce((sum,value)=>sum+value,0);putString(header,checksum.toString(8).padStart(6,'0')+'\0 ',148,8);
    parts.push(header,file.data,Buffer.alloc((512-file.data.length%512)%512));
  }
  parts.push(Buffer.alloc(1024));return Buffer.concat(parts);
}
function installerHeader(version,payloadHash) {
  return `#!/bin/sh
# Amazon Research Open ${version} — self-extracting Linux installer.
# This file contains only application files and production JS dependencies.
set -eu
if [ "\${1:-}" = "--help" ] || [ "\${1:-}" = "-h" ]; then
  printf '%s\\n' 'Amazon Research Open ${version}' 'Usage: sh this-file.run [--prefix DIR] [--port 8787] [--host 0.0.0.0] [--system] [--no-service] [--offline]' 'Includes production dependencies; downloads a verified Node runtime only if needed.' 'See docs/DEPLOYMENT.md in the source release for platform details.'
  exit 0
fi
[ -f "$0" ] || { echo 'Run this downloaded file using sh, not through a pipe.' >&2; exit 1; }
work=$(mktemp -d "\${TMPDIR:-/tmp}/amazon-research-open.XXXXXXXX")
cleanup() {
  case "$work" in "\${TMPDIR:-/tmp}"/amazon-research-open.*) rm -rf -- "\${work:?}" ;; *) echo 'Refusing unexpected cleanup path.' >&2 ;; esac
}
trap cleanup EXIT HUP INT TERM
line=$(awk '/^__AMAZON_RESEARCH_PAYLOAD__$/ { print NR + 1; exit }' "$0")
[ -n "$line" ] || { echo 'Installer payload missing.' >&2; exit 1; }
tail -n +"$line" "$0" > "$work/payload.tar.gz"
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$work/payload.tar.gz"); actual=\${actual%% *}
elif command -v shasum >/dev/null 2>&1; then
  actual=$(shasum -a 256 "$work/payload.tar.gz"); actual=\${actual%% *}
else
  echo 'sha256sum or shasum is required to verify this installer.' >&2; exit 1
fi
[ "$actual" = '${payloadHash}' ] || { echo 'Installer checksum failed; download the file again.' >&2; exit 1; }
tar -xzf "$work/payload.tar.gz" -C "$work"
sh "$work/amazon-research-open-${version}/scripts/install.sh" --source-dir "$work/amazon-research-open-${version}" --skip-install "$@"
exit $?
__AMAZON_RESEARCH_PAYLOAD__
`;
}
export async function buildRelease({outputDir=path.join(ROOT,'.artifacts','releases'),sourceOnly=false}={}) {
  const pkg=JSON.parse(await fs.readFile(path.join(ROOT,'package.json'),'utf8'));
  const lock=JSON.parse(await fs.readFile(path.join(ROOT,'package-lock.json'),'utf8'));
  if(pkg.version!==lock.version || pkg.version!==lock.packages?.['']?.version) throw new Error('package 与 lock 版本不一致。');
  for(const required of ['src/web-server.js','web/index.html','web/app.js','scripts/install.sh']) await fs.access(path.join(ROOT,required));
  const source=await collect(SOURCE_ITEMS);const prefix=`amazon-research-open-${pkg.version}/`;
  await fs.mkdir(outputDir,{recursive:true});
  const sourceArchive=gzipSync(makeTar(source,prefix),{level:9});
  const sourcePath=path.join(outputDir,`amazon-research-open-${pkg.version}-source.tar.gz`);
  await fs.writeFile(sourcePath,sourceArchive);
  const artifacts=[{path:sourcePath,bytes:sourceArchive.length,sha256:SHA(sourceArchive),type:'source',files:source.length}];
  if(!sourceOnly) {
    const production=await collect(['node_modules'],{dependencies:true});
    const payload=gzipSync(makeTar([...source,...production],prefix),{level:9});
    const header=Buffer.from(installerHeader(pkg.version,SHA(payload)));
    const run=Buffer.concat([header,payload]);const runPath=path.join(outputDir,`amazon-research-open-${pkg.version}-linux.run`);
    await fs.writeFile(runPath,run,{mode:0o755});
    artifacts.push({path:runPath,bytes:run.length,sha256:SHA(run),type:'linux-installer',files:source.length+production.length,payloadSha256:SHA(payload)});
  }
  const manifest={version:pkg.version,builtAt:new Date().toISOString(),node:process.version,artifacts};
  await fs.writeFile(path.join(outputDir,'release-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  await fs.writeFile(path.join(outputDir,'SHA256SUMS'),artifacts.map(item=>`${item.sha256}  ${path.basename(item.path)}`).join('\n')+'\n');
  return manifest;
}
if(process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const args=process.argv.slice(2);let outputDir;let sourceOnly=false;
  for(let index=0;index<args.length;index++) {
    if(args[index]==='--source-only') sourceOnly=true;
    else if(args[index]==='--output-dir' && args[index+1]) outputDir=path.resolve(args[++index]);
    else throw new Error(`未知参数：${args[index]}`);
  }
  console.log(JSON.stringify(await buildRelease({outputDir,sourceOnly}),null,2));
}
