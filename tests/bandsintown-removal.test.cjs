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
    editor:1, footer:1, deleteButton:1, formDelete:1, dialogs:1, classicTitle:2, titledPane:1, classicReason:1,
    classicReasonOption:1, classicMenu:'hidden', modernDescription:0, expandedPicker:0, listbox:0, confirm:1,
  });
  for (const privateValue of [fixture.privateText, 'A private unauthorized replacement', original]) {
    assert.equal((message + result.issue).includes(privateValue), false);
  }
});

// Mirrors the controls exposed by the two artist editor layouts. The classic picker keeps
// its options in the DOM while clipped. The modern picker portals the listbox outside the dialog.
function removalFixture(layout, options = {}) {
  const { runInNewContext } = require('node:vm');
  const modern=layout==='modern';
  const count={opens:0,reasonSelections:0,submits:0,notifications:0,eventReads:0};
  const privateText = 'Private Artist Name / private@example.invalid / private input';
  const dialogTitle=options.title || title;
  const dialogId=options.dialogId || id;
  let url=options.path || original, open=Boolean(options.alreadyOpen), expanded=false, selected=false, valid=true, receipt=false;
  const visible={
    empty:()=>false, page:()=>true, opener:()=>!open && url===original,
    modern:()=>open && modern, legacy:()=>open && !modern, legacyTitle:()=>open && !modern,
    bothLegacyTitles:()=>open && !modern?2:0,
    dialogTitle:()=>open, existingDialog:()=>open, description:()=>open, confirm:()=>open, picker:()=>open, legacyMenu:()=>open && !modern,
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
          if (selector==='[role="dialog"]:visible, [aria-modal="true"]:visible, .bit-popup-title:visible') return locator('existingDialog');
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
      evaluate:async fn=>runInNewContext('('+fn.toString()+')(element)',{
        element:{},getComputedStyle:()=>({overflowY:expanded && !options.clipped?'auto':'hidden'})
      }),
      async click() {
        assert.ok(visible[key]?.(),'control is visible: '+key);
        switch(key){
          case 'opener': count.opens++; open=true; break;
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
        'form.event-form':1, '.event-buttons':1, 'button.delete-btn':1, '[role="dialog"]':open?1:0,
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
  return {count,page,privateText,run:()=>removeCancelledEvent(page,id,async()=>valid)};
}
