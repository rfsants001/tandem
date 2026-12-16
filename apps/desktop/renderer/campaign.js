(() => {
  const api = window.tandem?.workflow;
  if (!api?.campaignInfo) return;
  const el = id => document.getElementById('campaign-' + id);
  const dialog = document.getElementById('campaign');
  const feedback = el('feedback');
  const provider = el('provider');
  const model = el('model');
  const labels = {
    spawn: 'Aparecimento', collect: 'Coleta', defeat: 'Derrota', objective: 'Objetivo',
    reward: 'Recompensa', choice: 'Decisão', travel: 'Troca de mapa', cinematic: 'Cutscene', checkpoint: 'Gravação',
  };
  let selection;
  let current;
  let epoch = 0;
  let providerRequest = 0;
  let busy = false;

  function message(error) {
    const text = error?.message?.split('Error: ').pop() || '';
    return !text || text.length > 240 || /[\\/]|^[A-Z_]+:/.test(text) ? 'Não foi possível concluir. Confira a instalação e o provedor.' : text;
  }
  function controls() {
    const disabled = busy || !current;
    provider.disabled = disabled;
    model.disabled = disabled || !model.value;
    el('generate').disabled = disabled || !model.value;
    el('import').disabled = disabled;
    el('export').disabled = disabled || !current?.review;
  }
  async function chooseModels() {
    const request = ++providerRequest;
    model.replaceChildren(new Option('Buscando modelos…', ''));
    el('model-status').textContent = '';
    controls();
    try {
      const list = await api.recipeModels(provider.value);
      if (request !== providerRequest) return;
      model.replaceChildren(...(list.length ? list.map(m => new Option(m.label || m.id, m.id)) :
        [new Option('Nenhum modelo', '')]));
      const preference = document.getElementById('usage-model')?.value;
      if (preference && list.some(m => m.id === preference)) model.value = preference;
      if (!list.length) el('model-status').textContent = 'Configure um modelo ou importe um módulo pronto.';
    } catch (error) {
      if (request !== providerRequest) return;
      model.replaceChildren(new Option('Indisponível', ''));
      el('model-status').textContent = message(error);
    } finally { if (request === providerRequest) controls(); }
  }
  function render(review) {
    current.review = review;
    el('result').hidden = !review;
    if (!review) return;
    el('revision').textContent = 'Ensaio aprovado · ' + review.revision.slice(0, 12);
    el('checks').replaceChildren(...review.checks.map(check => {
      const li = document.createElement('li');
      li.textContent = check;
      return li;
    }));
    const rules = review.mod.rules;
    el('timing').textContent = 'Início em ' + rules.startDelayMs + ' ms · corrigir desvios acima de '
      + rules.maxDriftMs + ' ms · decisões ' + (rules.guestChoice ? 'dos dois, validadas pelo host.' : 'do host.');
    el('bindings').replaceChildren(...rules.bindings.flatMap(({ event, op }) => {
      const label = document.createElement('dt');
      label.textContent = labels[op];
      const value = document.createElement('dd');
      value.textContent = event;
      return [label, value];
    }));
  }

  async function openCampaign() {
    if (!selection || dialog.open) return;
    const id = selection.id;
    const version = ++epoch;
    current = null;
    busy = false;
    el('form').hidden = el('result').hidden = true;
    el('game').textContent = selection.name;
    el('build').textContent = 'Conferindo o executável…';
    el('support').textContent = '';
    feedback.textContent = '';
    dialog.showModal();
    dialog.scrollTop = 0;
    try {
      const { info, current: saved } = await api.campaignInfo(id);
      if (epoch !== version) return;
      current = { id, info };
      el('build').textContent = [info.engine, info.machine, info.executable, info.build.slice(0, 12)].join(' · ');
      el('support').textContent = info.events.length
        ? 'Inventário encontrado. O jogo precisa de um adaptador que implemente esses eventos.'
        : 'Sem integração nativa verificada. A IA pode criar regras portáteis para ensaio e exportação. Ainda não dá para jogar esta campanha.';
      el('events').textContent = info.events.length ? info.events.join(', ') : 'Nenhum evento nativo informado.';
      const preference = document.getElementById('setting-provider').value;
      provider.value = ['codex-account', 'claude-api'].includes(preference) ? preference : 'ollama';
      el('form').hidden = false;
      render(saved);
      await chooseModels();
    } catch (error) {
      if (epoch !== version) return;
      el('build').textContent = 'Análise interrompida';
      feedback.textContent = message(error);
    }
  }

  async function execute(action) {
    if (!current || busy) return;
    const { id, info, review } = current;
    const version = epoch;
    busy = true;
    controls();
    feedback.textContent = action === 'generate' ? 'Gerando com IA e testando os dois participantes…' : 'Conferindo a revisão…';
    try {
      if (action === 'export') {
        const folder = await api.exportCampaign(id, info.fingerprint, review.revision);
        if (epoch === version) feedback.textContent = folder
          ? 'Pasta ' + folder + ' criada. No PC 2, importe apenas campaign.tandemcampaign.' : 'Exportação cancelada.';
        return;
      }
      const result = action === 'generate'
        ? await api.generateCampaign(id, info.fingerprint, provider.value, model.value)
        : await api.importCampaign(id, info.fingerprint);
      if (epoch !== version) return;
      if (!result) { feedback.textContent = 'Importação cancelada.'; return; }
      render(result);
      feedback.textContent = 'Módulo validado e salvo neste PC. Nenhum arquivo do jogo foi alterado.';
      el('result').scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (epoch === version) feedback.textContent = message(error);
    } finally {
      if (epoch === version) { busy = false; controls(); }
    }
  }
  document.addEventListener('tandem:game-selected', ({ detail }) => {
    if (selection?.id !== detail?.id && dialog.open) dialog.close();
    selection = detail;
    el('open').hidden = !detail?.executable || detail.status === 'unavailable';
  });
  el('open').addEventListener('click', openCampaign);
  el('choice').addEventListener('click', () => {
    document.getElementById('mod-choice-dialog').close();
    openCampaign();
  });
  el('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    epoch++;
    providerRequest++;
    current = null;
    if (!el('open').hidden) el('open').focus();
  });
  for (const action of ['export', 'generate', 'import']) el(action).addEventListener('click', () => execute(action));
  provider.addEventListener('change', chooseModels);
})();
