import { expect, test } from '@playwright/test';
import { login } from './login';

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
  await page.getByTestId('new-field-report').click();
  await page.getByLabel('Visit title').fill('Lounge speakers');
  await page.getByTestId('record-field-report').click();
  await page.getByTestId('stop-field-recording').click();
  await expect(page.getByLabel('Accomplished')).toHaveValue('We installed two speakers.');
  await expect(page.getByLabel('Still to do')).toHaveValue('We need to test the projector.');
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
  await page.getByRole('searchbox',{name:'Search reports'}).fill('utility closet');
  await expect(page.getByTestId('field-report-row')).toHaveCount(1);
  await page.getByRole('searchbox',{name:'Search reports'}).fill('unrelated report');
  await expect(page.getByText('No reports match this search.')).toBeVisible();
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
  const title=page.getByLabel('Visit title');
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
  const title=page.getByLabel('Visit title');
  await title.fill('Outdoor theater');
  await page.getByRole('button',{name:'Enter bullets manually'}).click();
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
