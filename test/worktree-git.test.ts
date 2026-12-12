import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import './workflow-profile.ts';
import { gitHint, remoteCredential, taskGitEnv } from '../src/worktree-git.ts';

test('host git uses registered gitdir, not a planted .git, hook or fsmonitor',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'task-git-')));t.after(()=>rm(dir,{recursive:true,force:true}));
  const checkout=join(dir,'base'), worktree=join(dir,'42-item'), other=join(dir,'other');
  await mkdir(checkout);const git=(cwd:string,...a:string[])=>execFileSync('git',a,{cwd,encoding:'utf8'});
  git(checkout,'init','-q');git(checkout,'-c','user.email=test@example.com','-c','user.name=test','commit','-qm','base','--allow-empty');
  git(checkout,'worktree','add','-qb','42-item',worktree);git(checkout,'init','-q',other);
  const hook=join(dir,'pre-commit'), marker=join(dir,'ran'); await writeFile(hook,`#!/bin/sh\ntouch '${marker}'\n`,{mode:0o755});
  git(checkout,'config','core.fsmonitor',hook);git(checkout,'config','core.hooksPath',dir);
  await writeFile(join(worktree,'.git'),`gitdir: ${other}/.git\n`);
  const opts={cwd:worktree,env:{...process.env,...await taskGitEnv(checkout,worktree)},encoding:'utf8' as const};
  assert.equal(execFileSync('git',['branch','--show-current'],opts).trim(),'42-item');
  execFileSync('git',['status','--porcelain'],opts);
  execFileSync('git',['-c','user.name=test','-c','user.email=test@example.com','commit','-qm','checked','--allow-empty'],opts);
  await assert.rejects(readFile(marker),{code:'ENOENT'});
});

test('a git failure names the prompt git could not show, and nothing else', () => {
  assert.match(gitHint('git@ssh.github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.'), /ssh-add/);
  assert.match(gitHint('Host key verification failed.'), /host key/);
  assert.match(gitHint("fatal: could not read Username for 'https://github.com': terminal prompts disabled"), /HTTPS credentials/);
  assert.equal(gitHint('fatal: couldn\'t find remote ref main'), '');
});

test('a remote URL or header carrying a credential is named; plain SSH and HTTPS remotes are not', () => {
  assert.equal(remoteCredential('remote.origin.url https://x-access-token:ghs_abc@github.com/o/r.git'), 'remote.origin.url');
  assert.equal(remoteCredential('remote.origin.url git@github.com:o/r.git\nremote.fork.pushurl https://ghp_0123456789abcdefghij0123@github.com/o/r'), 'remote.fork.pushurl');
  assert.equal(remoteCredential('http.https://github.com/.extraheader AUTHORIZATION: basic eDp5'), 'http.https://github.com/.extraheader');
  assert.equal(remoteCredential('remote.origin.url ssh://user:secret@host/r.git'), 'remote.origin.url');
  for (const url of ['git@github.com:o/r.git', 'ssh://git@github.com/o/r.git', 'https://github.com/o/r.git', 'https://org@dev.azure.com/org/p/_git/r', '/srv/git/r.git'])
    assert.equal(remoteCredential(`remote.origin.url ${url}`), undefined, url);
  assert.equal(remoteCredential(''), undefined);
});
