import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

test.use({serviceWorkers:'block'});

async function selectFixture(page:Page){
  const name='Report stop '+Date.now();
  const r=await page.request.post('/api/projects/projects',{data:{name}});
  expect(r.ok()).toBeTruthy();
  await page.getByLabel('Find a client or project').first().fill(name);
  await page.getByText(name,{exact:true}).click();
}


test('record, review and correct a field entry and search for it in the same project', async ({page},info)=>{
  await login(page,'pm@e2e.test');
  const name='Audio reports '+info.project.name;
  const id=await page.evaluate(async name=>{
    const r=await fetch('/api/projects/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})});
    return (await r.json()).id;
  },name);
  await page.route('**/field-reports/voice/status',route=>route.fulfill({json:{transcription:false,formatting:false}}));
  await page.addInitScript(()=>{
    // Provide only a synthetic speech result. No device access or external audio request.
    Object.defineProperty(window,'SpeechRecognition',{value:class{
      onstart!:()=>void;
      onresult!:(e:unknown)=>void;
      onend!:()=>void;
      start(){this.onstart();}
      stop(){
        this.onresult({results:[[{transcript:'We installed two speakers. We need to test the projector. The PIN is 4567.'}]]});
        this.onend();
      }
      abort(){}
    }});
  });
  await page.goto('/jobs/projects/'+id);
  await page.getByTestId('link-project-reports').click();
  await expect(page.getByText(name,{exact:true}).first()).toBeVisible();
  await expect(page.getByLabel('Report notes')).toBeEditable();
  await expect(page.getByLabel('Visit title')).toHaveCount(0);
  await page.getByTestId('record-field-report').click();
  await page.getByTestId('stop-field-recording').click();
  await page.getByTestId('review-field-report').click();
  await expect(page.getByText(/Private details were omitted/)).toBeVisible();
  await expect(page.getByLabel('Additional notes')).toHaveValue(/We installed two speakers.\s+We need to test the projector./);
  await page.getByLabel('Visit title').fill('Lounge speakers');
  await page.getByTestId('save-field-report').click();
  const detail=page.getByTestId('field-report-detail');
  await expect(detail).toContainText('Lounge speakers');
  await expect(detail).not.toContainText('4567');
  await page.getByRole('button',{name:'Edit report'}).click();
  await page.getByLabel('Additional notes').fill('Patch leads are in the utility closet.');
  await page.getByTestId('save-field-report').click();
  await expect(detail).toContainText('utility closet');
  await expect(page.getByRole('button',{name:'Back to reports'})).toHaveCount(0);
  await page.getByRole('button',{name:'Go back',exact:true}).click();
  await expect(page).toHaveURL('/jobs/field-reports?projectId='+id);
  await page.getByRole('button',{name:'Search previous reports'}).click();
  await page.getByRole('searchbox',{name:'Search reports'}).fill('utility closet');
  await expect(page.getByTestId('field-report-row')).toHaveCount(1);
  await page.getByRole('searchbox',{name:'Search reports'}).fill('unrelated report');
  await expect(page.getByText('No reports match this search.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button',{name:'Search previous reports'})).toBeFocused();
  await expect(page.getByRole('searchbox',{name:'Search reports'})).toHaveCount(0);
  await expect(page.getByTestId('field-report-row')).toHaveCount(1);
  await page.goto('/jobs/field-reports');
  await page.getByRole('link',{name:'Equipment',exact:true}).click();
  await expect(page.getByTestId('select-project')).toBeVisible();
});

test('the shared back action protects report drafts and cancels without a navigation loop', async ({page, isMobile, browserName}) => {
  await login(page,'pm@e2e.test');
  await page.goto('/jobs/field-reports');
  const back=page.getByRole('button',{name:'Go back',exact:true});
  const add=page.getByTestId('new-field-report');
  await add.click();
  await selectFixture(page);
  const title=page.getByLabel('Report notes');
  await title.fill('Dining room speakers');
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  const dialog=page.getByRole('alertdialog',{name:'Discard this draft?'});
  await dialog.getByRole('button',{name:'Keep editing'}).click();
  await expect(title).toHaveValue('Dining room speakers');
  await back.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(title).toHaveValue('Dining room speakers');
  if (isMobile && browserName==='chromium') {
    const touch=await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:4,y:370}]});
    for (let x=24;x<=204;x+=20) {
      await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:370}]});
    }
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await touch.detach();
  } else await back.click();
  await dialog.getByRole('button',{name:'Discard',exact:true}).click();
  await expect(add).toBeVisible();
  await back.click();
  await expect(page).toHaveURL('/jobs');
});

test('report filters keep both native date pickers visible beside the tablet sidebar', async ({page})=>{
  await login(page,'pm@e2e.test');
  await page.goto('/jobs/field-reports');
  await page.getByRole('button',{name:'Filters'}).click();
  for(const width of [768,820,1440]){
    await page.setViewportSize({width,height:852});
    await page.evaluate(()=>document.fonts.ready);
    for(const name of ['From','Through']){
      const input=page.getByLabel(name,{exact:true});
      await expect(input).toBeVisible();
      expect(await input.evaluate(el=>el.scrollWidth-el.clientWidth),name+' at '+width).toBeLessThanOrEqual(1);
    }
  }
});

test('Back protects report edits until the author chooses to discard them',async({page})=>{
  await login(page,'pm@e2e.test');
  await page.goto('/jobs/field-reports');
  await page.getByTestId('new-field-report').click();
  await selectFixture(page);
  await page.getByLabel('Report notes').fill('Bring more speaker wire.');
  await page.getByTestId('review-field-report').click();
  const title=page.getByLabel('Visit title');
  await title.fill('Outdoor theater');
  await page.getByRole('button',{name:'Add section'}).click();
  await page.getByRole('menuitem',{name:'Accomplished'}).click();
  const done=page.getByLabel('Accomplished');
  await done.fill('Installed and tested both speakers.');
  const entries=await page.evaluate(()=>window.history.length);
  const prompt=page.getByRole('alertdialog',{name:'Discard this draft?'});
  await page.evaluate(()=>window.history.back());
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button',{name:'Keep editing'}).click();
  await expect(title).toHaveValue('Outdoor theater');
  await expect(done).toHaveValue('Installed and tested both speakers.');
  await page.getByRole('button',{name:'Go back',exact:true}).click();
  await expect(prompt).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(prompt).toBeHidden();
  await expect(done).toHaveValue('Installed and tested both speakers.');
  await page.evaluate(()=>window.history.back());
  await prompt.getByRole('button',{name:'Discard',exact:true}).click();
  await expect(page.getByTestId('new-field-report')).toBeVisible();
  expect(await page.evaluate(()=>window.history.length)).toBe(entries);
});

test('writing uses explicit consent, preserves notes and protects edits without another paid draft', async ({page},info)=>{
  await login(page,'pm@e2e.test');
  const id=await page.evaluate(async name=>{
    const r=await fetch('/api/projects/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})});
    return (await r.json()).id;
  },'Composer '+info.project.name);
  await page.route('**/field-reports/voice/status',r=>r.fulfill({json:{transcription:true,formatting:true}}));
  const input='We mounted the TV. The left speaker buzzes.';
  const calls: unknown[]=[];
  await page.route('**/field-reports/voice/organize',r=>{
    calls.push(r.request().postDataJSON());
    return r.fulfill({json:{title:'Theater installation',sections:{done:['Mounted the TV.'],notes:['The left speaker buzzes.']},restored:true}});
  });
  await page.goto('/jobs/field-reports?projectId='+id);
  const notes=page.getByLabel('Report notes');
  await notes.fill(input);
  await expect(page.getByText(/sends notes to OpenAI/)).toBeVisible();
  expect(calls).toHaveLength(0);
  const date=await page.getByLabel('Work date').inputValue();
  const arrow=page.getByTestId('review-field-report');
  await arrow.click();
  await expect(page.getByLabel('Visit title')).toHaveValue('Theater installation');
  expect(calls).toEqual([{date,transcript:input,consent:true}]);
  await expect(page.getByLabel('Still to do')).toHaveCount(0);
  await expect(page.getByText(/Some original wording/)).toBeVisible();
  const done=page.getByLabel('Accomplished');
  await done.fill('Mounted the theater TV.');
  await page.getByRole('button',{name:'Back to notes'}).click();
  await expect(notes).toHaveValue(input);
  await arrow.click();
  await expect(done).toHaveValue('Mounted the theater TV.');
  expect(calls).toHaveLength(1);
  await page.getByRole('button',{name:'Use original text'}).click();
  await page.getByRole('button',{name:'Keep editing'}).click();
  await expect(done).toHaveValue('Mounted the theater TV.');
  await page.getByTestId('save-field-report').click();
  await expect(page.getByTestId('field-report-detail')).toContainText('Mounted the theater TV.');
  await page.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{value:{writeText:async(text:string)=>{document.title=text;}}});});
  await page.getByRole('button',{name:'Copy text'}).click();
  await expect(page).toHaveTitle(/Mounted the theater TV/);
  await page.getByRole('button',{name:'Go back',exact:true}).click();
  await notes.fill('Do not lose these notes.');
  await page.getByTestId('field-report-row').first().click();
  await page.getByRole('button',{name:'Keep editing'}).click();
  await expect(notes).toHaveValue('Do not lose these notes.');
  await page.getByTestId('field-report-row').first().click();
  await page.getByRole('button',{name:'Discard',exact:true}).click();
  await expect(page.getByTestId('field-report-detail')).toBeVisible();
});

test('writer and save failures keep the original and edited notes for retry', async ({page})=>{
  await login(page,'pm@e2e.test');
  await page.route('**/field-reports/voice/status',r=>r.fulfill({json:{transcription:true,formatting:true}}));
  await page.route('**/field-reports/voice/organize',r=>r.fulfill({status:502,json:{error:'Draft unavailable.'}}));
  await page.goto('/jobs/field-reports?edit=1');
  await selectFixture(page);
  const notes=page.getByLabel('Report notes');
  const input='Mounted the TV and installed the Denon 3800. The left speaker buzzes.';
  await notes.fill(input);
  await page.getByRole('button',{name:'Write draft with OpenAI'}).click();
  await expect(page.getByText('Draft unavailable.')).toBeVisible();
  await expect(notes).toHaveValue(input);
  await page.getByRole('button',{name:'Use original text'}).click();
  const original=page.getByLabel('Additional notes');
  await expect(original).toHaveValue(/Denon 3800.\s+The left speaker buzzes./);
  const attempts:string[]=[];
  await page.route('**/api/projects/field-reports',r=>{
    attempts.push(r.request().postDataJSON().requestId);
    return attempts.length===1?r.fulfill({status:503,json:{error:'Retry the save.'}}):r.continue();
  });
  await original.fill('The left speaker buzzes after reconnecting.');
  const save=page.getByTestId('save-field-report');
  await save.click();
  await expect(page.getByText('Retry the save.')).toBeVisible();
  await expect(original).toHaveValue('The left speaker buzzes after reconnecting.');
  await save.click();
  await expect(page.getByTestId('field-report-detail')).toContainText('buzzes after reconnecting.');
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toBe(attempts[1]);
});
