const test = require('node:test');
const assert = require('node:assert/strict');
const { removeCancelledEvent } = require('../worker/bandsintown-removal');

const id = '12345';
const root = 'https://artists.bandsintown.com/artists/3251702/events/';
const original = root + id;
const canceled = 'This event was canceled';
const title = 'Are you sure you want to remove this event?';
const description = 'It will be removed from your Bandsintown page within minutes. This action cannot be undone.';

for (const layout of ['legacy', 'modern']) {
  test(layout + ' removal verifies the canceled reason before submitting the exact event', async () => {
    const fixture = removalFixture(layout);
    const result = await fixture.run();
    assert.equal(result.status, 'verified');
    assert.equal(fixture.count.opens, 1);
    assert.equal(fixture.count.reasonSelections, 1);
    assert.equal(fixture.count.submits, 1);
    assert.equal(fixture.count.notifications, 0);
    assert.equal(fixture.count.eventReads, 1);
  });
}

test('a stale event ID or calendar revision prevents submission', async t => {
  for (const condition of ['different editor', 'different modern dialog', 'revision changed']) {
    await t.test(condition, async () => {
      const fixture=removalFixture('modern', {
        path: condition==='different editor' ? root+'23456' : original,
        dialogId: condition==='different modern dialog' ? '23456' : id,
        changeAfterSelection: condition==='revision changed',
      });
      if (condition === 'revision changed') await assert.rejects(fixture.run(), /no longer current/);
      else assert.match((await fixture.run()).issue, condition==='different editor'?/\[event-path\]/:/\[dialog-count\]/);
      assert.equal(fixture.count.submits, 0);
    });
  }
});

test('a sharing prompt or new notification control blocks final confirmation', async t => {
  for (const layout of ['legacy','modern']) await t.test(layout, async () => {
    const fixture=removalFixture(layout, {notify:true});
    assert.match((await fixture.run()).issue, /\[dialog-notifications\]/);
    assert.equal(fixture.count.submits, 0);
    assert.equal(fixture.count.notifications, 0);
  });
});

test('a dropdown that fails to commit its reason never submits', async () => {
  const fixture=removalFixture('legacy', {commitReason:false});
  assert.match((await fixture.run()).issue, /\[reason-selection\]/);
  assert.equal(fixture.count.submits, 0);
});

test('an unconfirmed removal sends one confirmation and returns to review', async () => {
  const fixture=removalFixture('modern', {receipt:false,uncertain:true});
  const result=await fixture.run();
  assert.equal(fixture.count.submits, 1);
  assert.equal(result.status, 'review');
});

test('a clipped legacy menu never selects its hidden option', async () => {
  const fixture=removalFixture('legacy', {clipped:true});
  assert.match((await fixture.run()).issue, /\[reason-menu-clipped\]/);
  assert.equal(fixture.count.reasonSelections,0);
  assert.equal(fixture.count.submits,0);
});
test('an aria-only notification checkbox blocks an otherwise unchanged dialog', async () => {
  const fixture = removalFixture('modern', {ariaNotify:true});
  assert.match((await fixture.run()).issue, /\[dialog-toggle\]/);
  assert.equal(fixture.count.submits, 0);
  assert.equal(fixture.count.notifications, 0);
});

test('an unfamiliar dialog title blocks the final confirmation', async () => {
  const fixture = removalFixture('modern', {title:'Send a cancellation announcement?'});
  assert.match((await fixture.run()).issue, /\[dialog-title\]/);
  assert.equal(fixture.count.submits, 0);
});

test('an already open dialog for another event stays untouched', async () => {
  const fixture = removalFixture('modern', {dialogId:'23456',alreadyOpen:true});
  assert.match((await fixture.run()).issue, /\[other-dialog\]/);
  assert.deepEqual(fixture.openerClicks, []);
  assert.equal(fixture.count.opens, 0);
  assert.equal(fixture.count.submits, 0);
});

test('a redirect receipt must still be confirmed by reading the stored event itself', async () => {
  const fixture = removalFixture('modern', {unrelatedReceipt:true,receipt:false});
  assert.equal((await fixture.run()).status, 'review');
  assert.equal(fixture.count.eventReads, 1);
  assert.equal(fixture.count.submits, 1);
});

test('an accepted click timeout verifies the stored receipt with a single submission', async () => {
  const fixture = removalFixture('legacy', {uncertain:true});
  assert.equal((await fixture.run()).status, 'verified');
  assert.equal(fixture.count.eventReads, 1);
  assert.equal(fixture.count.submits, 1);
});

test('the classic form is identified when its clipped progress fallback duplicates the title', async () => {
  const fixture = removalFixture('legacy', {alreadyOpen:true});
  assert.equal(await fixture.page.locator('.bit-popup-title:visible').filter({hasText:title}).count(), 2);
  assert.equal((await fixture.run()).status, 'verified');
  assert.equal(fixture.count.opens, 0);
  assert.equal(fixture.count.submits, 1);
});

test('a guard explains the mismatch and logs only structural counts', async t => {
  const fixture = removalFixture('legacy', {description:'A private unauthorized replacement',alreadyOpen:true});
  const log = t.mock.method(console, 'info', () => {});
  const result = await fixture.run();
  assert.equal(result.status, 'review');
  assert.match(result.issue, /\[dialog-description-text\]/);
  assert.equal(fixture.count.submits, 0);
  assert.equal(log.mock.callCount(), 1);
  const [label, message] = log.mock.calls[0].arguments;
  assert.equal(label, 'Bandsintown removal guard:');
  const diagnostic = JSON.parse(message);
  assert.deepEqual(Object.keys(diagnostic).sort(), ['code','controls']);
  assert.equal(diagnostic.code, 'dialog-description-text');
  assert.deepEqual(diagnostic.controls, {
    editor:1, footer:1, deleteButton:1, formDelete:1, dialogs:1, markedModal:1, nativeModal:0, classicTitle:2, titledPane:1, classicReason:1,
    classicReasonOption:1, classicMenu:'hidden', modernDescription:0, expandedPicker:0, listbox:0, confirm:1,
  });
  for (const privateValue of [fixture.privateText, 'A private unauthorized replacement', original]) {
    assert.equal((message + result.issue).includes(privateValue), false);
  }
});

test('a nonmodal panel leaves an actionable editor available for the verified removal', async () => {
  const fixture = removalFixture('legacy', {panel:'nonmodal'});
  assert.equal((await fixture.run()).status, 'verified');
  assert.deepEqual(fixture.openerClicks, ['trial','click']);
  assert.equal(fixture.count.opens, 1);
  assert.equal(fixture.count.submits, 1);
});

test('a nonmodal panel that intercepts the trial leaves the editor untouched', async () => {
  const fixture = removalFixture('legacy', {panel:'nonmodal',intercept:true});
  assert.match((await fixture.run()).issue, /\[delete-opener-obstructed\]/);
  assert.deepEqual(fixture.openerClicks, ['trial']);
  assert.equal(fixture.count.opens, 0);
  assert.equal(fixture.count.submits, 0);
});

test('an unrelated modal stays open even when its bounds leave the editor button uncovered', async () => {
  const fixture = removalFixture('legacy', {panel:'modal'});
  assert.match((await fixture.run()).issue, /\[other-dialog\]/);
  assert.deepEqual(fixture.openerClicks, []);
  assert.equal(fixture.count.opens, 0);
  assert.equal(fixture.count.submits, 0);
});

test('a native modal with an implicit role blocks the editor without a trial', async () => {
  const fixture = removalFixture('modern', {panel:'native'});
  assert.match((await fixture.run()).issue, /\[other-dialog\]/);
  assert.deepEqual(fixture.openerClicks, []);
  assert.equal(fixture.count.submits, 0);
});

test('a clipped modal marker can coexist with a reachable editor', async () => {
  const fixture = removalFixture('legacy', {panel:'clipped'});
  assert.equal((await fixture.run()).status, 'verified');
  assert.deepEqual(fixture.openerClicks, ['trial','click']);
  assert.equal(fixture.count.submits, 1);
});

test('a true modal appearing during the trial stops the actual click', async () => {
  const fixture = removalFixture('legacy', {panel:'nonmodal',openModalAfterTrial:true});
  assert.match((await fixture.run()).issue, /\[other-dialog\]/);
  assert.deepEqual(fixture.openerClicks, ['trial']);
  assert.equal(fixture.count.submits, 0);
});

test('a revision changing during the actionability trial cannot open the removal dialog', async () => {
  const fixture = removalFixture('legacy', {panel:'nonmodal',changeDuringTrial:true});
  await assert.rejects(fixture.run(), /no longer current/);
  assert.deepEqual(fixture.openerClicks, ['trial']);
  assert.equal(fixture.count.opens, 0);
  assert.equal(fixture.count.submits, 0);
});

test('an overlay appearing after a passed trial prevents the unforced click', async () => {
  const fixture = removalFixture('legacy', {panel:'nonmodal',interceptAfterTrial:true});
  assert.match((await fixture.run()).issue, /\[delete-opener-obstructed\]/);
  assert.deepEqual(fixture.openerClicks, ['trial','click']);
  assert.equal(fixture.count.opens, 0);
  assert.equal(fixture.count.submits, 0);
});

test('a single editor modal may own the verified footer button', async () => {
  const fixture = removalFixture('legacy', {panel:'editor'});
  assert.equal((await fixture.run()).status, 'verified');
  assert.deepEqual(fixture.openerClicks, ['trial','click']);
  assert.equal(fixture.count.opens, 1);
  assert.equal(fixture.count.submits, 1);
});

test('a modal with ambiguous editor controls cannot qualify as the event editor', async () => {
  const fixture = removalFixture('legacy', {panel:'editor',duplicateFooter:true});
  assert.match((await fixture.run()).issue, /\[other-dialog\]/);
  assert.deepEqual(fixture.openerClicks, []);
  assert.equal(fixture.count.submits, 0);
});

test('an editor modal containing another event’s removal confirmation stays untouched', async () => {
  const fixture = removalFixture('modern', {panel:'editor', nestedWrongEvent:true});
  assert.match((await fixture.run()).issue, /\[other-dialog\]/);
  assert.deepEqual(fixture.openerClicks, []);
  assert.equal(fixture.count.opens, 0);
  assert.equal(fixture.count.submits, 0);
});

test('a nested confirmation that appears during the editor trial prevents a real click', async () => {
  const fixture = removalFixture('legacy', {panel:'editor', nestWrongEventAfterTrial:true});
  assert.match((await fixture.run()).issue, /\[other-dialog\]/);
  assert.deepEqual(fixture.openerClicks, ['trial']);
  assert.equal(fixture.count.opens, 0);
  assert.equal(fixture.count.submits, 0);
});

// Mirrors the controls exposed by the two artist editor layouts. The classic picker keeps
// its options in the DOM while clipped. The modern picker portals the listbox outside the dialog.
function removalFixture(layout, options = {}) {
  const { runInNewContext } = require('node:vm');
  const modern=layout==='modern';
  const count={opens:0,reasonSelections:0,submits:0,notifications:0,eventReads:0};
  const openerClicks = [];
  let intercept = Boolean(options.intercept);
  const panelOpen = () => Boolean(options.panel);
  let activePanel = options.panel;
  let nestedWrongEvent = Boolean(options.nestedWrongEvent);
  const modalOpen = () => open || ['modal','native','clipped','editor'].includes(activePanel);
  const privateText = 'Private Artist Name / private@example.invalid / private input';
  const dialogTitle=options.title || title;
  const dialogId=options.dialogId || id;
  let url=options.path || original, open=Boolean(options.alreadyOpen), expanded=false, selected=false, valid=true, receipt=false;
  const visible={
    empty:()=>false, page:()=>true, opener:()=>!open && url===original,
    modern:()=>open && modern, legacy:()=>open && !modern, legacyTitle:()=>open && !modern,
    bothLegacyTitles:()=>open && !modern?2:0,
    dialogTitle:()=>open, existingDialog:()=>open || panelOpen(), modalDialog:modalOpen, description:()=>open, confirm:()=>open, picker:()=>open, legacyMenu:()=>open && !modern,
    legacyOption:()=>open && !modern, innerButton:()=>open && !modern && expanded,
    list:()=>open && modern && expanded, option:()=>open && modern && expanded,
    notify:()=>open && Boolean(options.ariaNotify),
  };
  const matches=(pattern,value)=>typeof pattern==='string'?pattern===value:pattern?.test(value);
  function locator(key) {
    return {
      count:async()=>Number(visible[key]?.() || 0),
      isVisible:async()=>Boolean(visible[key]?.()), isEnabled:async()=>Boolean(visible[key]?.()),
      first(){return this;}, or(){return this;}, waitFor:async()=>{},
      filter(opts) { return opts.hasText && ['legacyTitle','bothLegacyTitles'].includes(key) && !matches(opts.hasText,dialogTitle) ? locator('empty') : this; },
      locator(selector) {
        if (key==='page') {
          if (selector.includes('[role="dialog"]') && selector.includes('aria-describedby="event-'+dialogId+'-delete-description"')) return locator('modern');
          if (selector.includes('.bit-popup-title:visible') && selector.includes('[role="dialog"]:visible')) {
            return activePanel==='native' && !selector.includes('dialog:modal') ? locator('empty') : locator('existingDialog');
          }
          if (selector==='dialog:modal, [aria-modal="true"], [role="dialog"][aria-describedby^="event-"][aria-describedby$="-delete-description"], [role="dialog"]:has(.bit-popup-title)') return locator('modalDialog');
          if (selector==='.bit-popup-title:visible') return locator('bothLegacyTitles');
          if (selector==='[role="dialog"][aria-modal="true"] .popup-content .bit-popup-title:has(+ .bit-popup-description):visible') return locator('legacyTitle');
          if (selector==='.event-buttons button.delete-btn:visible') return locator('opener');
        }
        if (key==='legacyTitle' && selector==='xpath=..') return locator('legacy');
        if (key==='modern' || key==='legacy') {
          if (selector===(modern?'#event-'+dialogId+'-delete-description':'.bit-popup-description')) return locator('description');
          if (!modern && selector==='.delete-reason-options input#userPopupCompanyRole[name="reason"]') return locator('picker');
          if (!modern && selector==='.delete-reason-options .bit-dropdown-options > ul') return locator('legacyMenu');
          if (!modern && selector==='.delete-reason-options .bit-dropdown-options li[role="option"][value="CANCELED"]') return locator('legacyOption');
          if (/checkbox|role=.switch/.test(selector)) return locator('notify');
        }
        return locator('empty');
      },
      getByText(pattern) {
        return (key==='modern' || key==='legacy') && matches(pattern,dialogTitle) ? locator('dialogTitle') : locator('empty');
      },
      getByRole(role,attrs={}) {
        if (key==='page' && role==='listbox') return locator('list');
        if ((key==='modern' || key==='legacy') && role==='button' && matches(attrs.name,'Delete')) return locator('confirm');
        if ((key==='modern' || key==='legacy') && ['checkbox','switch'].includes(role)) return locator('notify');
        if (key==='modern' && role==='combobox' && matches(attrs.name,'Please tell us why')) return locator('picker');
        if (key==='list' && role==='option' && matches(attrs.name,canceled)) return locator('option');
        if (key==='legacyOption' && role==='button' && matches(attrs.name,canceled)) return locator('innerButton');
        return locator('empty');
      },
      innerText:async()=>({
        description:options.description || description,dialogTitle,legacyTitle:dialogTitle,opener:'Delete',confirm:'Delete',picker:selected?canceled:'Select',
        modern:[dialogTitle,description,options.notify?'Notify my followers':''].join(' '),
        legacy:[dialogTitle,description,options.notify?'Notify my followers':''].join(' '),
      })[key]||'',
      getAttribute:async attr=>attr==='aria-expanded' && key==='picker'?String(expanded):
        attr==='aria-selected' && key==='legacyOption'?String(selected):null,
      inputValue:async()=>selected?canceled:'',
      evaluateAll:async fn=>{
        assert.equal(key, 'modalDialog');
        const rect = {top:10,left:10,bottom:60,right:100,width:90,height:50};
        const parent = activePanel==='clipped' ? {getBoundingClientRect:()=>({...rect,bottom:rect.top}),parentElement:null} : null;
        const box = {
          matches:()=>false, checkVisibility:()=>true, getClientRects:()=>[rect],
          getBoundingClientRect:()=>rect, closest:()=>null, parentElement:parent,
          querySelectorAll:()=>[], contains:()=>false, getAttribute:()=>null,
        };
        const editor = {...box, matches:selector=>selector==='dialog:modal' && activePanel==='native'};
        const otherEvent = {
          ...box, parentElement:editor,
          getAttribute:name=>name==='aria-describedby'?'event-23456-delete-description':null,
        };
        const opener = {...box, textContent:'Delete',innerText:'Delete',type:'button'};
        const footer = {...box, querySelectorAll:selector=>selector==='button.delete-btn'?[opener]:[]};
        const form = {...box, querySelectorAll:selector=>{
          if (selector==='.event-buttons') return options.duplicateFooter?[footer,{...footer}]:[footer];
          if (selector==='input[name="start_time"]') return [box];
          return [];
        }};
        if (activePanel==='editor') {
          editor.contains=node=>node===form || node===footer || node===opener;
          editor.querySelectorAll=selector=>selector.includes('delete-description') && nestedWrongEvent ? [otherEvent] : [];
          opener.closest=selector=>selector==='form.event-form'?form:editor;
          form.parentElement=editor;
          footer.parentElement=form;
          opener.parentElement=footer;
        }
        const nodes = modalOpen() ? [editor] : [];
        if (nestedWrongEvent) nodes.push(otherEvent);
        const document = {querySelectorAll:selector=>selector==='form.event-form'?[form]:[]};
        return runInNewContext('('+fn.toString()+')(nodes)', {
          nodes, document, innerWidth:1000, innerHeight:800,
          window:{innerWidth:1000, innerHeight:800},
          getComputedStyle:element=>({display:'block',visibility:'visible',opacity:'1',overflowX:'visible', overflowY:element===parent?'hidden':'visible'}),
        });
      },
      evaluate:async fn=>runInNewContext('('+fn.toString()+')(element)',{
        element:{},getComputedStyle:()=>({overflowY:expanded && !options.clipped?'auto':'hidden'})
      }),
      async click(clickOptions = {}) {
        assert.ok(visible[key]?.(),'control is visible: '+key);
        switch(key){
          case 'opener': {
            const trial = clickOptions.trial === true;
            openerClicks.push(clickOptions.force ? 'forced' : trial ? 'trial' : 'click');
            if ((intercept || activePanel==='native') && !clickOptions.force) throw Error('Another element intercepts pointer events');
            if (trial) {
              if (options.changeDuringTrial) valid = false;
              if (options.interceptAfterTrial) intercept = true;
              if (options.openModalAfterTrial) activePanel = 'modal';
              if (options.nestWrongEventAfterTrial) nestedWrongEvent = true;
              return;
            }
            count.opens++; open = true;
            break;
          }
          case 'picker': expanded=true; break;
          case 'option':
          case 'innerButton': count.reasonSelections++; expanded=false; selected=options.commitReason!==false;
            if (options.changeAfterSelection) valid=false;
            break;
          case 'notify': count.notifications++; break;
          case 'confirm':
            assert.ok(selected); count.submits++; open=false;
            if(options.receipt!==false || options.unrelatedReceipt){url=root+'upcoming';receipt=true;}
            if(options.uncertain) throw Error('Interaction timeout after click');
            break;
          default: assert.fail('Unexpected control click: '+key);
        }
      }
    };
  }
  const page=Object.assign(locator('page'),{
    url:()=>url,waitForURL:async predicate=>{if(!predicate(new URL(url))) throw Error('Timed out');},
    goto:async next=>{
      assert.equal(new URL(next).origin,new URL(original).origin);
      assert.equal(new URL(next).pathname,new URL(original).pathname);
      count.eventReads++;
      receipt=receipt && options.receipt!==false;
      url=receipt?root+'upcoming':next;
    },
    evaluate:async fn=>{
      const counts = {
        'form.event-form':1, '.event-buttons':1, 'button.delete-btn':1, '[role="dialog"]':Number(open)+Number(panelOpen())+Number(nestedWrongEvent),
        '[aria-modal="true"]':Number(open)+Number(['editor','modal','clipped'].includes(activePanel))+Number(nestedWrongEvent), 'dialog:modal':Number(activePanel==='native'),
        '.bit-popup-title':open && !modern?2:0, '.delete-reason-options':open && !modern?1:0,
        '.popup-content .bit-popup-title:has(+ .bit-popup-description)':open && !modern?1:0,
        '.delete-reason-options input[name="reason"]':open && !modern?1:0,
        '.delete-reason-options .bit-dropdown-options > ul':open && !modern?1:0,
        'li[role="option"][value="CANCELED"]':open && !modern?1:0,
        '[id^="event-"][id$="-delete-description"]':open && modern?1:0,
        '[role="dialog"] [role="combobox"][aria-expanded="true"]':open && modern && expanded?1:0,
        '[role="listbox"]':open && modern && expanded?1:0,
      };
      const node = {getClientRects:()=>[{}],value:privateText,textContent:privateText,innerText:privateText};
      const button = (textContent,scope)=>({...node,textContent,closest:selector=>selector===scope});
      const buttons = [button('Delete','form'), button(privateText,'form')];
      if (open) buttons.push(button('Delete','[role="dialog"]'));
      const document = {
        querySelectorAll:selector=>selector==='button' ? buttons : Array.from({length:counts[selector] || 0},()=>node),
        body:node, cookie:privateText,
      };
      return runInNewContext('('+fn.toString()+')()', {
        history:{state:{state:{eventDeletedOrCancelled:receipt}}},document,
        getComputedStyle:()=>({visibility:'visible',overflowY:expanded?'auto':'hidden'}), location:{href:url},
      });
    },
  });
  return {count,page,privateText,openerClicks,run:()=>removeCancelledEvent(page,id,async()=>valid)};
}
