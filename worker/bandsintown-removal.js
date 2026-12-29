const title = /^Are you sure you want to remove this event\?$/i;
const reason = 'This event was canceled';
const description = 'It will be removed from your Bandsintown page within minutes. This action cannot be undone.';
const review = issue => ({ status:'review', issue });
const timeout = { timeout:4000 };

async function removeCancelledEvent(page, id, current, stage = () => {}, targetUrl) {
  const target = new URL(targetUrl || 'https://artists.bandsintown.com/artists/3251702/events/' + id + '?version=single-page');
  const storedPath = '/artists/3251702/events/' + id;
  const upcoming = '/artists/3251702/events/upcoming';
  const at = path => {
    const url = new URL(page.url());
    return url.origin === target.origin && url.pathname.replace(/\/$/, '') === path;
  };
  const guard = async () => {
    if (!at(storedPath) || !await current()) throw new Error('Browser job is no longer current');
  };
  const needsCheck = async (code, explanation) => {
    // Capture structure only: no page text, form values, URL, or session information.
    const controls = await page.evaluate(() => {
      const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
      const nodes = selector => [...document.querySelectorAll(selector)].filter(visible);
      const count = selector => Math.min(3, nodes(selector).length);
      const menus = nodes('.delete-reason-options .bit-dropdown-options > ul');
      const overflow = menus.length === 1 ? getComputedStyle(menus[0]).overflowY : '';
      const namedDelete = nodes('button').filter(button => button.textContent.trim() === 'Delete');
      return {
        editor:count('form.event-form'), footer:count('.event-buttons'), deleteButton:count('button.delete-btn'),
        formDelete:Math.min(3,namedDelete.filter(button => button.closest('form')).length),
        dialogs:count('[role="dialog"]'), classicTitle:count('.bit-popup-title'),
        titledPane:count('.popup-content .bit-popup-title:has(+ .bit-popup-description)'),
        classicReason:count('.delete-reason-options input[name="reason"]'),
        classicReasonOption:count('li[role="option"][value="CANCELED"]'),
        classicMenu:menus.length !== 1 ? (menus.length ? 'multiple' : 'none') :
          ['auto','hidden'].includes(overflow) ? overflow : 'other',
        modernDescription:count('[id^="event-"][id$="-delete-description"]'),
        expandedPicker:count('[role="dialog"] [role="combobox"][aria-expanded="true"]'),
        listbox:count('[role="listbox"]'), confirm:Math.min(3,namedDelete.filter(button => button.closest('[role="dialog"]')).length)
      };
    }).catch(() => ({}));
    console.info('Bandsintown removal guard:', JSON.stringify({code,controls}));
    return review('Check the removal dialog for this exact event in Bandsintown. ' + explanation + ' [' + code + ']');
  };
  if (!/^\d{1,30}$/.test(id) || target.pathname !== storedPath || !at(storedPath)) return needsCheck('event-path', 'The stored event editor is not open.');

  const modern = page.locator('[role="dialog"][aria-describedby="event-' + id + '-delete-description"]:visible');
  // The classic popup mounts a clipped loading pane containing the same title.
  // Only the editable pane puts the event-removal description directly after the title.
  const legacyTitle = page.locator('[role="dialog"][aria-modal="true"] .popup-content .bit-popup-title:has(+ .bit-popup-description):visible').filter({hasText:title});
  if (!await modern.count() && !await legacyTitle.count()) {
    if (await page.locator('[role="dialog"]:visible, [aria-modal="true"]:visible, .bit-popup-title:visible').count()) return needsCheck('other-dialog', 'Another dialog is open in the editor.');
    stage('opening the stored event removal dialog');
    let opener = page.locator('.event-buttons button.delete-btn:visible');
    if (!await opener.count()) {
      opener = page.locator('form:visible').filter({has:page.locator('input[name="start_time"]')})
        .getByRole('button', {name:'Delete',exact:true});
    }
    if (await opener.count() !== 1) return needsCheck('delete-opener-count', 'The event editor did not show one Delete button.');
    if (!await opener.isEnabled() || (await opener.innerText()).trim() !== 'Delete') return needsCheck('delete-opener-state', 'The editor’s Delete button was disabled or its label changed.');
    await guard();
    await opener.click(timeout);
    await modern.or(legacyTitle).first().waitFor({state:'visible',...timeout}).catch(() => {});
  }
  const modernCount = await modern.count(), legacyCount = await legacyTitle.count();
  if (modernCount + legacyCount !== 1) return needsCheck('dialog-count', 'The expected event confirmation dialog could not be identified.');
  const dialog = modernCount ? modern : legacyTitle.locator('xpath=..');
  const descriptionNode = dialog.locator(modernCount ? '#event-' + id + '-delete-description' : '.bit-popup-description');
  const final = dialog.getByRole('button',{name:'Delete',exact:true});
  const dialogProblem = async () => {
    if (await dialog.count() !== 1 || await descriptionNode.count() !== 1) return 'dialog-description-count';
    if ((await descriptionNode.innerText()).trim() !== description) return 'dialog-description-text';
    if (await dialog.getByText(title,{exact:true}).count() !== 1) return 'dialog-title';
    if (await dialog.locator('input[type="checkbox"], [role="checkbox"], [role="switch"]').count()) return 'dialog-toggle';
    const text = (await dialog.innerText()).replace(/\s+/g,' ');
    return /\b(?:notify|message|email|text|alert|announce to)\s+(?:my |your |the |all )?(?:fans|followers|attendees|ticket holders)|\b(?:followers|attendees|fans)\s+(?:will|may)\s+(?:receive|be (?:notified|alerted))\b/i.test(text) ? 'dialog-notifications' : null;
  };
  const dialogIssue = code => needsCheck(code, code === 'dialog-toggle' || code === 'dialog-notifications' ? 'The dialog includes an unexpected notification or sharing control.' : 'The provider’s removal confirmation text or structure changed.');
  let problem = await dialogProblem();
  if (problem) return dialogIssue(problem);

  stage('selecting the cancellation reason');
  const picker = modernCount ? dialog.getByRole('combobox',{name:'Please tell us why',exact:true}) :
    dialog.locator('.delete-reason-options input#userPopupCompanyRole[name="reason"]');
  if (await picker.count() !== 1 || !await picker.isVisible() || !await picker.isEnabled()) return needsCheck('reason-picker', 'The cancellation reason field was missing or unavailable.');
  const selected = async () => modernCount ? (await picker.innerText()).trim() === reason : await picker.inputValue() === reason;
  const legacyOption = dialog.locator('.delete-reason-options .bit-dropdown-options li[role="option"][value="CANCELED"]');
  if (!await selected()) {
    await guard();
    await picker.click(timeout);
    // The legacy menu keeps options in the accessibility tree while clipped.
    // Only mousedown on the child button updates the reason. The new listbox is a portal.
    let choice;
    if (modernCount) {
      if (await picker.getAttribute('aria-expanded') !== 'true') return needsCheck('reason-picker-closed', 'The cancellation reason menu did not open.');
      const lists = page.getByRole('listbox').filter({visible:true});
      if (await lists.count() !== 1) return needsCheck('reason-listbox', 'The opened list of reasons could not be identified.');
      choice = lists.getByRole('option',{name:reason,exact:true});
    } else {
      const menu = dialog.locator('.delete-reason-options .bit-dropdown-options > ul');
      if (await menu.count() !== 1 || !await menu.evaluate(node => getComputedStyle(node).overflowY === 'auto')) return needsCheck('reason-menu-clipped', 'The classic reason menu was still closed.');
      choice = legacyOption.getByRole('button',{name:reason,exact:true});
    }
    if (await choice.count() !== 1 || !await choice.isVisible()) return needsCheck('reason-option', 'The opened list did not contain one visible cancellation reason.');
    await guard();
    await choice.click(timeout);
  }
  if (!await selected() || (!modernCount && await legacyOption.getAttribute('aria-selected') !== 'true')) {
    return needsCheck('reason-selection', 'The provider did not confirm selection of the cancellation reason.');
  }
  problem = await dialogProblem();
  if (problem) return dialogIssue(problem);
  if (await final.count() !== 1 || !await final.isEnabled()) return needsCheck('delete-confirm', 'The dialog did not show one enabled Delete confirmation.');

  stage('confirming removal of the stored event');
  await guard();
  // A timeout may follow an accepted click. Read the receipt without ever submitting twice.
  try { await final.click(timeout); } catch {}
  stage('checking the stored event removal receipt');
  const waitUpcoming = () => page.waitForURL(url => url.origin === target.origin && url.pathname === upcoming,{timeout:4500}).catch(() => {});
  const receipt = async () => at(upcoming) && await page.evaluate(() => history.state?.state?.eventDeletedOrCancelled === true);
  await waitUpcoming();
  // Only the result from reopening this exact event can confirm its identity.
  if (at(storedPath) || at(upcoming)) {
    await page.goto(target.href,{waitUntil:'domcontentloaded',timeout:10000});
    await waitUpcoming();
    if (await receipt()) return {status:'verified'};
  }
  return review('Bandsintown did not confirm removal of this event. Check its public listing before retrying.');
}

module.exports = { removeCancelledEvent };
