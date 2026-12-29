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
  const needsCheck = () => review('Check the removal dialog for this exact event in Bandsintown. Its controls or notification settings could not be verified.');
  if (!/^\d{1,30}$/.test(id) || target.pathname !== storedPath || !at(storedPath)) return needsCheck();

  const modern = page.locator('[role="dialog"][aria-describedby="event-' + id + '-delete-description"]:visible');
  const legacyTitle = page.locator('.bit-popup-title:visible').filter({hasText:title});
  if (!await modern.count() && !await legacyTitle.count()) {
    if (await page.locator('[role="dialog"]:visible, [aria-modal="true"]:visible, .bit-popup-title:visible').count()) return needsCheck();
    stage('opening the stored event removal dialog');
    let opener = page.locator('.event-buttons button.delete-btn:visible');
    if (!await opener.count()) {
      opener = page.locator('form:visible').filter({has:page.locator('input[name="start_time"]')})
        .getByRole('button', {name:'Delete',exact:true});
    }
    if (await opener.count() !== 1 || !await opener.isEnabled() || (await opener.innerText()).trim() !== 'Delete') return needsCheck();
    await guard();
    await opener.click(timeout);
    await modern.or(legacyTitle).first().waitFor({state:'visible',...timeout}).catch(() => {});
  }
  const modernCount = await modern.count(), legacyCount = await legacyTitle.count();
  if (modernCount + legacyCount !== 1) return needsCheck();
  const dialog = modernCount ? modern : legacyTitle.locator('xpath=..');
  const descriptionNode = dialog.locator(modernCount ? '#event-' + id + '-delete-description' : '.bit-popup-description');
  const final = dialog.getByRole('button',{name:'Delete',exact:true});
  const safeDialog = async () => {
    if (await dialog.count() !== 1 || await descriptionNode.count() !== 1 || (await descriptionNode.innerText()).trim() !== description) return false;
    if (await dialog.getByText(title,{exact:true}).count() !== 1 || await dialog.locator('input[type="checkbox"], [role="checkbox"], [role="switch"]').count()) return false;
    const text = (await dialog.innerText()).replace(/\s+/g,' ');
    return !/\b(?:notify|message|email|text|alert|announce to)\s+(?:my |your |the |all )?(?:fans|followers|attendees|ticket holders)|\b(?:followers|attendees|fans)\s+(?:will|may)\s+(?:receive|be (?:notified|alerted))\b/i.test(text);
  };
  if (!await safeDialog()) return needsCheck();

  stage('selecting the cancellation reason');
  const picker = modernCount ? dialog.getByRole('combobox',{name:'Please tell us why',exact:true}) :
    dialog.locator('.delete-reason-options input#userPopupCompanyRole[name="reason"]');
  if (await picker.count() !== 1 || !await picker.isVisible() || !await picker.isEnabled()) return needsCheck();
  const selected = async () => modernCount ? (await picker.innerText()).trim() === reason : await picker.inputValue() === reason;
  const legacyOption = dialog.locator('.delete-reason-options .bit-dropdown-options li[role="option"][value="CANCELED"]');
  if (!await selected()) {
    await guard();
    await picker.click(timeout);
    // The legacy menu keeps options in the accessibility tree while clipped.
    // Only mousedown on the child button updates the reason. The new listbox is a portal.
    let choice;
    if (modernCount) {
      if (await picker.getAttribute('aria-expanded') !== 'true') return needsCheck();
      const lists = page.getByRole('listbox').filter({visible:true});
      if (await lists.count() !== 1) return needsCheck();
      choice = lists.getByRole('option',{name:reason,exact:true});
    } else {
      const menu = dialog.locator('.delete-reason-options .bit-dropdown-options > ul');
      if (await menu.count() !== 1 || !await menu.evaluate(node => getComputedStyle(node).overflowY === 'auto')) return needsCheck();
      choice = legacyOption.getByRole('button',{name:reason,exact:true});
    }
    if (await choice.count() !== 1 || !await choice.isVisible()) return needsCheck();
    await guard();
    await choice.click(timeout);
  }
  if (!await selected() || (!modernCount && await legacyOption.getAttribute('aria-selected') !== 'true') ||
      !await safeDialog() || await final.count() !== 1 || !await final.isEnabled()) return needsCheck();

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
