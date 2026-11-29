import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../src/db.mjs';
import {profferaOwnerShadowCommandSha} from '../src/proffera-comment-command.mjs';
import {enqueueManualReview} from '../src/manual-review.mjs';

const sha='a'.repeat(40);
const payload={action:'created',repository:{full_name:'ibboabdoli-ai/Proffera'},
  issue:{number:954,pull_request:{}},sender:{login:'ibboabdoli-ai',id:276185358},
  comment:{user:{login:'ibboabdoli-ai',id:276185358},body:`@reviewforge-ibbo-dev shadow ${sha}`}};
const changed=(patch)=>({
  ...payload,...patch,
  sender:{...payload.sender,...patch.sender},
  comment:{...payload.comment,...patch.comment,
    user:{...payload.comment.user,...patch.comment?.user}}
});

test('only an exact Proffera owner PR command for an immutable SHA is accepted',()=>{
  assert.equal(profferaOwnerShadowCommandSha(payload),sha);
  for(const other of [
    changed({action:'edited'}),changed({repository:{full_name:'ibboabdoli-ai/other'}}),
    changed({issue:{number:954}}),changed({sender:{login:'other'}}),
    changed({sender:{id:999}}),changed({comment:{user:{login:'other'}}}),
    changed({comment:{body:'@reviewforge-ibbo-dev shadow'}}),
    changed({comment:{body:`@reviewforge-ibbo-dev shadow ${sha}\n@coderabbitai review`}}),
    changed({comment:{body:`@reviewforge-ibbo-dev shadow ${'b'.repeat(39)}`}})
  ])assert.equal(profferaOwnerShadowCommandSha(other),null);
});

test('signed installation and exact current head gate a single durable shadow job',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'rf-owner-comment-'));
  const db=openDatabase(join(dir,'fixture.sqlite'));
  try{
    db.prepare("INSERT INTO users(id,github_id,login) VALUES(1,276185358,'ibboabdoli-ai')").run();
    db.prepare("INSERT INTO installations(id,owner_user_id,account_login,status) VALUES(17,1,'ibboabdoli-ai','active')").run();
    db.prepare("INSERT INTO repositories(id,installation_id,name,full_name,html_url,enabled) VALUES(27,17,'Proffera','ibboabdoli-ai/Proffera','https://example.invalid/repo',1)").run();
    const policy={aiManualReviewRepositories:['ibboabdoli-ai/proffera'],
      aiShadowRepositories:['ibboabdoli-ai/proffera'],aiAllowedRepositories:['ibboabdoli-ai/proffera']};
    let pullCalls=0;
    const args={userId:1,repoFullName:'ibboabdoli-ai/Proffera',prNumber:954,
      expectedHeadSha:sha,expectedInstallationId:17,policy,
      installationToken:async()=> 'fixture-token',
      fetchPull:async()=>{pullCalls++;return {state:'open',title:'Fixture PR',user:{login:'owner'},
        base:{ref:'main'},head:{sha,repo:{full_name:'ibboabdoli-ai/Proffera'}}};}};
    await assert.rejects(enqueueManualReview(db,{...args,expectedInstallationId:18}),{status:403});
    await assert.rejects(enqueueManualReview(db,{...args,expectedHeadSha:'b'.repeat(40)}),{status:409});
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n,0);
    const first=await enqueueManualReview(db,args);
    assert.deepEqual(first,{id:1,headSha:sha,created:true});
    const second=await enqueueManualReview(db,args);
    assert.deepEqual(second,{id:1,headSha:sha,created:false});
    assert.equal(pullCalls,3);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n,1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM manual_review_requests').get().n,1);
    assert.equal(db.prepare('SELECT posted FROM reviews WHERE id=1').get().posted,0);
  }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
