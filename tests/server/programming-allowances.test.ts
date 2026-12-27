import { describe, expect, it } from 'vitest';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { customProgramming, freezeDeviceMinutes, minutesSummary } from '../../server/proposals/consultations/programming';
import { reviewCrewTime } from '../../server/proposals/consultations/crew-time-review';
import { linesFromPlan } from '../../server/proposals/consultations/materialize';
import { calculateQuote } from '@shared/proposals/calc';
import { catalogLabor } from '@shared/proposals/crew-plan';
import { prepareCatalogLabor } from '../../server/proposals/consultations/estimate-labor';
import { deviceDefaults } from '@shared/proposals/device-labor';
import { catalogAllowances } from '@shared/proposals/catalog-allowances';
import { catalogMinutes } from '@shared/proposals/device-minutes';

const extra='Allow three extra hours for custom Control4 programming beyond the controller setup.';
const yes='Client: Yes, please include that in the quote.';
function fixture(s: string, answer=yes, hubMinutes=0) {
  const plan: DraftPlan = {title:'Den', summary:'', scope:'', assumptions:[], openQuestions:[], rooms:[], finished:true,
    lines:[{ key:'a', name:'Control4 CORE 3 Controller',sku:'C4-CORE3',manufacturer:'Control4',model:'',quantity:1,
      priceCents:100, costCents:10,category:'Controller',taxable:false,room:'Den',system:'',source:'pricelist',productId:'pr_core',
      laborHoursPerUnit:4.5, imageUrl:'', note:'', msrpCents:null } as DraftLine], labor:[] };
  const source=s+'\n'+answer;
  freezeDeviceMinutes(plan);
  customProgramming(plan, source, [], hubMinutes);
  customProgramming(plan, source, [], hubMinutes);
  const lines=linesFromPlan(plan);
  const totals=calculateQuote({lines, laborRateCents:29500, laborCostCents:0, taxBps:0, laborTaxBps:0, discountBps:0,adjustments:[]});
  const checks=reviewCrewTime(plan,[],source,totals.hours);
  return {lines,plan,totals,checks,minutes:minutesSummary(lines,totals)};
}
describe('separate custom programming',()=>{
  it('shows charged crew additions once, without reserve time or unselected options in Review', () => {
    const { lines } = fixture('Ben: ' + extra);
    const optional = { ...lines[0], id: 'option', optional: true, selected: false };
    const crewPlan = { access: 0.5, integration: 0, returnVisit: 1, instruction: 0, reserve: 3 };
    const all = [...lines, optional];
    const totals = calculateQuote({ lines: all, crewPlan, laborRateCents: 29500, laborCostCents: 0,
      taxBps: 0, laborTaxBps: 0, discountBps: 0, adjustments: [] });
    expect(minutesSummary(all, totals, crewPlan)).toMatchObject({ installation: 120, programming: 420 });
    expect(totals.hours).toBe(9);
  });
  it('keeps half minutes exact and treats coax stock as route material',()=>{
    const bridge = catalogLabor({name:'Wi-Fi Bridge',manufacturer:'August Home',sku:'853984006052'},.125);
    expect(bridge.deviceLabor).toEqual({catalogVersion:2,installMinutes:7.5,programmingMinutes:0});
    const line={...fixture('Ben: Install the controller.').lines[0],...bridge,quantity:2};
    const totals=calculateQuote({lines:[line],laborRateCents:29500,laborCostCents:0,taxBps:0,laborTaxBps:0,discountBps:0,adjustments:[]});
    expect(totals.laborCents).toBe(7375);
    expect(catalogLabor({name:'Coaxial Cable',sku:'LMR®400 Equivalent Coaxial Cable 100ft'},.01))
      .toEqual({laborBasis:'total',laborHours:0});
  });
  it('checks all verified catalog splits, including fractional hours and local overrides',()=>{
    expect(Object.keys(catalogMinutes).length).toBeGreaterThan(120);
    for (const [key, [installMinutes,programmingMinutes]] of Object.entries(catalogMinutes)) {
      const [manufacturer,...rest] = key.split('|');
      const sku = rest.join('|');
      const p = {manufacturer,sku,name:sku};
      const update = catalogAllowances[key];
      if (update) expect(update[0], key).toBe(installMinutes + programmingMinutes);
      expect(deviceDefaults(p,Math.round((installMinutes+programmingMinutes)*1000/60)/1000),key)
        .toEqual({installMinutes: update?.[1] ?? installMinutes, programmingMinutes: update?.[2] ?? programmingMinutes});
    }
    expect(catalogLabor({name:'Control4 CORE 3',manufacturer:'Control4',sku:' C4-CORE3 '},4.5).deviceLabor)
      .toEqual({catalogVersion:2,installMinutes:30,programmingMinutes:240});
    expect(deviceDefaults({manufacturer:'UniFi',sku:'UDM-Pro'},1)).toEqual({installMinutes:15,programmingMinutes:45});
    expect(deviceDefaults({manufacturer:'UniFi',sku:'U7-PRO'},.5)).toEqual({installMinutes:30,programmingMinutes:15});
    expect(deviceDefaults({manufacturer:'Lutron',sku:'RadioRA 3 Processor'},4.5)).toEqual({installMinutes:30,programmingMinutes:240});
    expect(deviceDefaults({manufacturer:'Control4',sku:'C4-CORE3'},2)).toEqual({installMinutes:120,programmingMinutes:0});
  });
  it('budgets previously unrated driver programming once without reviving excluded work',()=>{
    const p=fixture('Ben: Install the controller.').plan;
    p.lines[0]={...p.lines[0], name:'Control4 Tuya Driver', sku:'Tuya Driver',laborHoursPerUnit:0,deviceLabor:undefined};
    prepareCatalogLabor(p);freezeDeviceMinutes(p);
    expect(p.lines[0].deviceLabor).toEqual({catalogVersion:2,installMinutes:0,programmingMinutes:20});
    p.lines[0].laborHoursPerUnit=0;
    freezeDeviceMinutes(p);
    expect(p.lines[0].deviceLabor?.programmingMinutes).toBe(0);
  });
  it('adds only approved work beyond normal setup once, at the programming rate',()=>{
    const base=fixture('Ben: Install the controller.');
    const r=fixture('Ben: '+extra);
    expect(r.totals.laborCents-base.totals.laborCents).toBe(45000);
    expect(r.minutes.programming-base.minutes.programming).toBe(180);
    expect(r.lines[1]).toMatchObject({laborType:'Programming',quantity:3,priceCents:15000});
    expect(r.checks[0]).toMatchObject({status:'matches',work:'programming',comparedHours:3});
  });
  it('checks a driver allowance against programming even when other work costs more',()=>{
    const r=fixture('Ben: Allow another 45 minutes for Control4 driver programming beyond device setup.', 'Client: Let me think.');
    expect(r.checks[0]).toMatchObject({work:'programming',status:'review',comparedHours:0});
    expect(r.plan.finished).toBe(false);
    expect(r.lines).toHaveLength(1);
  });
  it.each(['Ben: We already include three hours of programming in the setup.',
    'Ben: Maybe add three hours of programming beyond the installation.',
    'Customer: '+extra, 'Speaker 2: '+extra, 'Ben: '+extra+' I meant one hour.',
    'Ben: '+extra+'\nClient: Skip the extra programming.',
    'Ben: '+extra+' It will be free.',
    'Ben: Allow three extra hours per room for programming beyond setup.',
    'Ben: Allow three extra hours for programming while they wire beyond setup.',
    'Ben: '+extra+'\nBen: Allow nine extra hours of programming beyond setup.'])('avoids automatic charges for %s',s=>{
    expect(fixture(s).lines).toHaveLength(1);
  });
  it('holds competing hub coverage',()=>{
    const r=fixture('Ben: '+extra,yes,30);
    expect(r.lines).toHaveLength(1);
    expect(r.checks[0]?.status).toBe('review');
  });
});
