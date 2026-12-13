(() => {
  let lastAction = '';
  let repeatAt = 0;
  function controls() {
    const region = document.querySelector('dialog[open]') || document;
    return [...region.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex="0"]')]
      .filter((item) => !item.matches(':disabled, [type="hidden"]') && !item.closest('[hidden], [inert]')
        && item.getClientRects().length && getComputedStyle(item).visibility === 'visible');
  }
  function focusNext(direction) {
    const list = controls();
    const current = list.indexOf(document.activeElement);
    let target;
    if (current < 0) target = direction > 0 ? list[0] : list.at(-1);
    else target = list[(current + direction + list.length) % list.length];
    target?.focus();
  }
  function sample(now) {
    requestAnimationFrame(sample);
    if (!document.hasFocus()) { lastAction = ''; return; }
    const controller = Array.from(navigator.getGamepads?.() || []).find((pad) => pad?.connected && pad.mapping === 'standard');
    if (!controller) return;
    const pressed = (button) => Boolean(controller.buttons[button]?.pressed);
    const [horizontal = 0, vertical = 0] = controller.axes;
    const select = document.activeElement?.matches('select:enabled') ? document.activeElement : null;
    const horizontalAction = pressed(14) || horizontal < -.55 ? -1 : pressed(15) || horizontal > .55 ? 1 : 0;
    const action = pressed(0) ? 'confirm' : pressed(1) ? 'back'
      : select && horizontalAction ? (horizontalAction < 0 ? 'option-previous' : 'option-next')
        : pressed(12) || pressed(14) || vertical < -.55 || horizontal < -.55 ? 'previous'
        : pressed(13) || pressed(15) || vertical > .55 || horizontal > .55 ? 'next' : '';
    const directional = action === 'previous' || action === 'next' || action.startsWith('option-');
    if (action === lastAction && (!directional || now < repeatAt)) return;
    repeatAt = now + (action === lastAction ? 160 : 320);
    lastAction = action;
    if (select && action.startsWith('option-')) {
      const options = [...select.options].filter((option) => !option.disabled && !option.closest('optgroup:disabled'));
      const index = options.indexOf(select.selectedOptions[0]);
      const option = options[index + horizontalAction];
      if (option) {
        select.value = option.value;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } else if (directional) focusNext(action === 'next' ? 1 : -1);
    if (action === 'confirm') {
      const current = document.activeElement;
      if (controls().includes(current)) {
        if (current.matches('select')) {
          try { current.showPicker?.(); } catch { current.focus(); }
        } else current.click();
      } else focusNext(1);
    }
    if (action === 'back') {
      const dialog = document.querySelector('dialog[open]');
      if (dialog) dialog.requestClose();
      else {
        const close = document.querySelector('#close-session');
        if (controls().includes(close)) close.click();
        else document.querySelector('[data-screen="library"]')?.click();
      }
    }
  }
  requestAnimationFrame(sample);
})();
