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
    pose: 'Movimento', equip: 'Equipamento', animation: 'Animação', ability: 'Poder', action: 'Ação',
    reward: 'Recompensa', choice: 'Decisão', travel: 'Troca de mapa', cinematic: 'Cutscene', checkpoint: 'Gravação',
  };
  let selection;
  let returnFocus;
  let current;
  let epoch = 0;
  let providerRequest = 0;
  let busy = false;

  function message(error) {
    const text = error?.message?.split('Error: ').pop() || '';
    if (text.includes('fetch failed')) return 'Provedor indisponível. Confira a conexão e as configurações de IA.';
    return !text || text.length > 240 || /[\\/]|^[A-Z_]+:/.test(text) ? 'Não foi possível concluir. Confira a instalação e o provedor.' : text;
  }
  function controls() {
    const disabled = busy || !current;
    provider.disabled = disabled;
    model.disabled = disabled || !model.value;
    el('generate').disabled = disabled || !model.value;
    el('native-generate').disabled = disabled || !model.value || !current?.native?.options;
    el('native-import').disabled = disabled || !current?.native?.options;
    el('native-export').disabled = disabled || !current?.native?.current;
    el('native-preview').disabled = disabled || !current?.archives?.length;
    el('native-options').disabled = disabled || !!current?.preview;
    el('bind').disabled = disabled;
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
    el('bind').hidden = !current.draftRevision || !!review;
    el('export').hidden = el('import').hidden = !!current.info.draft;
    el('result').hidden = !review;
    if (!review) return;
    el('revision').textContent = 'Ensaio local · partida em jogo pendente · ' + review.revision.slice(0, 12);
    el('checks').replaceChildren(...review.checks.map(check => {
      const li = document.createElement('li');
      li.textContent = check;
      return li;
    }));
    const rules = review.mod?.rules ?? review.rules;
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

  function renderNative(data) {
    if (data.archives) {
      current.archives = data.archives;
      current.preview = null;
      el('native-options').replaceChildren(...data.archives.map(a => new Option(a.name + ' · versão ' + a.version, a.id)));
      el('native-archive').hidden = !data.archives.length || !api.previewNative;
      updateSource();
    }
    el('native-preview').textContent = current.preview ? 'Voltar ao jogo instalado' : 'Conferir arquivo do mod';
    el('native-mode').textContent = current.preview
      ? 'Prévia do mod · SHA-256 conferido e verificação do Defender concluída. Somente o script foi lido. Compatibilidade em jogo pendente.'
      : 'Analisando o jogo instalado. Selecione o arquivo original para conferir o SHA-256 e analisar os scripts sem instalar nem executar o mod.';
    current.native = data;
    const table = data.current;
    el('native-index').textContent = data.count ? data.count.toLocaleString('pt-BR') + ' funções · '
      + data.modules + ' módulos · ' + data.options + ' candidatos' : 'Nenhuma função reconhecida para este build.';
    el('native-export').hidden = el('native-review').hidden = !table;
    el('native-summary').textContent = !data.options
      ? 'É preciso um inventário de eventos compatível. A geração nativa está desativada.'
      : 'A IA vincula funções deste build a eventos de campanha e do personagem. A sessão exige suporte do jogo em execução.';
    el('native-gaps').textContent = '';
    if (table) {
      const missing = data.channels.filter(op => !table.routes.some(r => r.op === op));
      el('native-summary').textContent = table.routes.length + ' de ' + data.channels.length
        + ' vínculos propostos · ' + data.revision.slice(0, 12);
      el('native-gaps').textContent = missing.length ? 'Co-op indisponível. Sem vínculo para ' +
        missing.map(op => labels[op].toLowerCase()).join(', ') + '.'
        : 'Vínculos ainda sem validação em jogo. É preciso confirmar cada evento e isolar o save do convidado.';
      el('native-time').textContent = 'Configuração proposta de ' + table.sampleHz + ' Hz e ' + table.bufferMs
        + ' ms de interpolação. A latência real ainda não foi medida aqui.';
      el('native-list').replaceChildren(...data.channels.flatMap(op => {
        const term = document.createElement('dt');
        term.textContent = labels[op];
        const value = document.createElement('dd');
        value.textContent = table.routes.find(r => r.op === op)?.symbol ?? 'Indisponível';
        return [term, value];
      }));
    }
    controls();
  }
  function updateSource() {
    const option = current?.archives?.find(a => a.id === el('native-options').value);
    if (option) el('native-source').href = option.source;
    else el('native-source').removeAttribute('href');
  }
  el('native-options').addEventListener('change', updateSource);
  async function analyzeNative(version, id, info) {
    if (!api.nativeInfo || info.draft) return;
    el('native').hidden = false;
    el('native-index').textContent = 'Lendo as funções desta versão…';
    try {
      const data = await api.nativeInfo(id, info.fingerprint);
      if (version === epoch) renderNative(data);
    } catch (error) {
      if (version === epoch) el('native-index').textContent = message(error);
    }
  }
  async function nativeAction(action) {
    if (busy || !current?.native) return;
    const { id, info, native } = current;
    const version = epoch;
    const status = el('native-feedback');
    busy = true;
    controls();
    status.textContent = action === 'generate' ? 'Analisando funções com IA…' : 'Conferindo o build e os scripts…';
    try {
      const args = [id, info.fingerprint, native.fingerprint];
      if (action === 'preview') {
        const restore = current.preview;
        const option = el('native-options').value;
        status.textContent = restore ? 'Lendo o jogo instalado…' : 'Conferindo o pacote e verificando com o Microsoft Defender…';
        const result = restore ? await api.nativeInfo(id, info.fingerprint) : await api.previewNative(...args, option);
        if (epoch !== version) return;
        if (!result) { status.textContent = 'Análise cancelada. O mapa anterior foi preservado.'; return; }
        current.preview = restore ? null : option;
        renderNative(result);
        status.textContent = restore ? 'Jogo instalado selecionado.' : 'Prévia pronta. Você pode gerar um mapa com IA ou importar o mapa do outro PC.';
        return;
      }
      if (action === 'export') {
        const folder = await api.exportNative(...args, native.revision);
        if (epoch === version) status.textContent = folder ? 'Exportado em ' + folder
          + (current.preview ? '. No PC 2, confira o mesmo mod e importe apenas campaign.tandemnative.' :
            '. No segundo PC, importe apenas campaign.tandemnative. Nenhum arquivo foi instalado.') : 'Exportação cancelada.';
        return;
      }
      const data = action === 'generate' ? await api.generateNative(...args, provider.value, model.value)
        : await api.importNative(...args);
      if (epoch !== version) return;
      if (!data) { status.textContent = 'Importação cancelada.'; return; }
      renderNative(data);
      status.textContent = 'Mapa salvo no Tandem. A instalação do jogo continua intacta.';
      el('native').scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (epoch === version) status.textContent = message(error);
    } finally { if (epoch === version) { busy = false; controls(); } }
  }
  async function openCampaign(target = selection) {
    if (!target || dialog.open) return;
    const id = target.id;
    returnFocus = id.startsWith('catalog-') ? document.activeElement : el('open');
    const version = ++epoch;
    current = null;
    busy = false;
    el('form').hidden = el('result').hidden = el('native').hidden = true;
    el('native-archive').hidden = true;
    el('native-export').hidden = el('native-review').hidden = true;
    el('native-review').open = false;
    for (const key of ['native-summary', 'native-gaps', 'native-feedback']) el(key).textContent = '';
    el('game').textContent = target.name;
    el('build').textContent = id.startsWith('catalog-') ? 'Consultando ficha…' : 'Conferindo o executável…';
    el('support').textContent = '';
    feedback.textContent = '';
    dialog.showModal();
    dialog.scrollTop = 0;
    try {
      const { info, current: saved, draftRevision } = await api.campaignInfo(id);
      if (epoch !== version) return;
      current = { id, info, draftRevision };
      el('build').textContent = info.draft ? info.engine + ' · Rascunho do catálogo · sem executável'
        : [info.engine, info.machine, info.executable, info.build.slice(0, 12)].join(' · ');
      el('support').textContent = info.draft
        ? 'A IA pode propor as regras. Para exportar, instale o jogo e vincule o rascunho ao build na Biblioteca. Jogar exige uma integração nativa.'
        : info.events.length
        ? 'Inventário encontrado. O jogo precisa de um adaptador que implemente esses eventos.'
        : 'Sem sessão validada no jogo. O ensaio de regras abaixo usa dois jogadores simulados.';
      el('events').textContent = info.events.length ? info.events.join(', ') : 'Nenhum evento nativo informado.';
      const preference = document.getElementById('setting-provider').value;
      provider.value = ['codex-account', 'claude-api'].includes(preference) ? preference : 'ollama';
      el('form').hidden = false;
      render(saved);
      await Promise.all([chooseModels(), analyzeNative(version, id, info)]);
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
    feedback.textContent = action === 'generate' ? 'Gerando com IA e ensaiando dois participantes locais…' : 'Conferindo a revisão…';
    try {
      if (action === 'export') {
        const folder = await api.exportCampaign(id, info.fingerprint, review.revision);
        if (epoch === version) feedback.textContent = folder
          ? 'Pasta ' + folder + ' criada. No PC 2, importe apenas campaign.tandemcampaign.' : 'Exportação cancelada.';
        return;
      }
      const result = action === 'generate'
        ? await api.generateCampaign(id, info.fingerprint, provider.value, model.value)
        : action === 'bind' ? await api.bindCampaign(id, info.fingerprint, current.draftRevision)
        : await api.importCampaign(id, info.fingerprint);
      if (epoch !== version) return;
      if (!result) { feedback.textContent = 'Importação cancelada.'; return; }
      render(result);
      feedback.textContent = info.draft ? 'Rascunho salvo neste PC. Aguardando a instalação do jogo.'
        : 'Regras salvas neste PC. Nenhum arquivo do jogo foi alterado.';
      el('result').scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (epoch === version) feedback.textContent = message(error);
    } finally {
      if (epoch === version) { busy = false; controls(); }
    }
  }
  document.addEventListener('tandem:game-selected', ({ detail }) => {
    if (selection?.id !== detail?.id && dialog.open && returnFocus === el('open')) dialog.close();
    selection = detail;
    el('open').hidden = !detail?.executable || detail.status === 'unavailable';
  });
  document.addEventListener('tandem:campaign-draft', ({ detail }) => openCampaign(detail));
  el('open').addEventListener('click', () => openCampaign());
  el('choice').addEventListener('click', () => {
    document.getElementById('mod-choice-dialog').close();
    openCampaign();
  });
  el('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    epoch++;
    providerRequest++;
    current = null;
    // A Steam refresh can replace the entire catalog while the model is running.
    const steamId = returnFocus?.dataset.campaignId;
    if (steamId && !returnFocus.isConnected) {
      returnFocus = Array.from(document.querySelectorAll('[data-campaign-id]'))
        .find(node => node.dataset.campaignId === steamId) ?? document.getElementById('catalog-search');
      const details = returnFocus.closest('details');
      if (details) details.open = true;
    }
    if (returnFocus?.isConnected && !returnFocus.hidden) returnFocus.focus();
  });
  for (const action of ['export', 'generate', 'import', 'bind']) el(action).addEventListener('click', () => execute(action));
  for (const action of ['generate', 'import', 'export', 'preview']) {
    el('native-' + action).addEventListener('click', () => nativeAction(action));
  }
  provider.addEventListener('change', chooseModels);
})();
