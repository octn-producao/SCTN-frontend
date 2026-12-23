const apiUrl = document.querySelector('meta[name="octn-api-url"]')?.content?.trim().replace(/\/$/, '') || '';
const params = new URLSearchParams(location.search);
const institutionId = params.get('institution') || 'geronvida';
const month = params.get('month') || '2027-01';
const endpoint = `/api/menus/${encodeURIComponent(institutionId)}/${encodeURIComponent(month)}`;
const mealKeys = ['breakfast','morning','lunch','afternoon','dinner','supper'];
const mealLabels = ['Café da manhã','Lanche da manhã','Almoço','Lanche da tarde','Jantar','Ceia'];
const message = document.getElementById('menu-message');
const workspace = document.getElementById('menu-workspace');
let csrfToken = '';
let menu = null;
let revision = '';
let dirty = false;
let sessionLogin = '';
const nutrientFields = [
  ['kcal','kcal'], ['carboidratos','Carb. g'], ['proteinas','Prot. g'], ['gorduras','Lip. g'],
  ['gordurasSaturadas','Sat. g'], ['gordurasTrans','Trans g'], ['fibras','Fibra g'], ['sodio','Sódio mg'],
];
let foodCatalog = new Map();
let pickingRow = null;
let operations = null;
let viewerMode = 'day';
let viewerDayIndex = 0;
let viewerWeek = 1;
let swipeStartX = null;
const treatmentWebForm = document.getElementById('treatmentweb-login');

async function connectionStatus() {
  const result = await request(`/api/menus/${encodeURIComponent(institutionId)}/treatmentweb/status`);
  document.getElementById('treatmentweb-organization').value = result.organization;
  document.getElementById('treatmentweb-status').textContent = result.connected
    ? `Conectado à ${result.organization} como ${result.login}.` : `Informe Organização, Login e Senha do TratamentoWeb para acessar os alimentos da ${result.organization}.`;
  return result;
}

treatmentWebForm.addEventListener('input', event => event.stopPropagation());
treatmentWebForm.addEventListener('change', event => event.stopPropagation());
treatmentWebForm.addEventListener('submit', async event => {
  event.preventDefault(); event.stopPropagation();
  const button = treatmentWebForm.querySelector('[type="submit"]'); button.disabled = true;
  const password = document.getElementById('treatmentweb-password');
  try {
    await refreshSession();
    await request(`/api/menus/${encodeURIComponent(institutionId)}/treatmentweb/connect`, { method:'POST',
      headers:{'X-OCTN-CSRF':csrfToken}, body:JSON.stringify({
        organization:document.getElementById('treatmentweb-organization').value.trim(),
        login:document.getElementById('treatmentweb-user').value.trim(), password:password.value }) });
    password.value = '';
    const connection = await connectionStatus();
    if (connection.connected) await loadFoods();
    else {
      foodCatalog = new Map();
      document.getElementById('catalog-status').textContent = 'Conecte ao TratamentoWeb para acessar os alimentos.';
    }
  } catch(error) { password.value = ''; document.getElementById('treatmentweb-status').textContent = error.message; }
  finally { button.disabled = false; }
});
document.getElementById('treatmentweb-disconnect').addEventListener('click', async () => {
  try {
    await refreshSession();
    await request(`/api/menus/${encodeURIComponent(institutionId)}/treatmentweb/disconnect`, { method:'POST', headers:{'X-OCTN-CSRF':csrfToken} });
    foodCatalog = new Map();
    await connectionStatus();
    document.getElementById('catalog-status').textContent = 'Conecte ao TratamentoWeb para acessar os alimentos.';
  } catch(error) { document.getElementById('treatmentweb-status').textContent = error.message; }
});

function setMessage(value, failed = false) {
  message.textContent = value;
  message.style.color = failed ? '#a13025' : '#15566a';
}

async function request(path, options = {}) {
  if (!apiUrl) throw new Error('API do SCTN não configurada.');
  const response = await fetch(`${apiUrl}${path}`, {
    method: options.method || 'GET',
    credentials: 'include',
    cache: 'no-store',
    headers: { Accept: 'application/json', ...(options.body ? {'Content-Type':'application/json'} : {}), ...(options.headers || {}) },
    body: options.body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Falha ao comunicar com o servidor.');
  return data;
}

async function refreshSession() {
  const session = await request('/api/auth/session');
  if (!session.authenticated || session.user?.cargo !== 'nutricionista') {
    throw new Error('Entre com uma conta de nutricionista na área profissional para abrir o cardápio.');
  }
  if (sessionLogin && session.user.username !== sessionLogin) {
    throw new Error('A sessão profissional mudou. Entre novamente antes de continuar.');
  }
  sessionLogin = session.user.username;
  csrfToken = session.csrfToken || '';
  return session;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, item => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[item]));
}

function foodDisplay(food) { return food.nome; }
function formatNumber(value) { return value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 3 }); }
function formatNutrients(values) {
  if (!values) return 'Composição pendente';
  return nutrientFields.map(([key,label]) => `${label}: ${formatNumber(values[key])}`).join(' · ');
}
function rowFoodId(row) {
  return row.dataset.foodId || '';
}
function rowData(row) {
  const foodId = rowFoodId(row);
  const grams = Number(row.querySelector('[data-grams]').value);
  const result = { foodId, grams };
  if (row.dataset.alternative === 'true') result.replacesFoodId = row.querySelector('[data-replaces]').value;
  return result;
}
function rowNutrients(row) {
  const line = rowData(row);
  if (!dirty && row.dataset.snapshotFoodId === line.foodId && Number(row.dataset.snapshotGrams) === line.grams && row.dataset.snapshotNutrients) {
    return JSON.parse(row.dataset.snapshotNutrients);
  }
  const food = foodCatalog.get(line.foodId);
  if (!food || !Number.isFinite(line.grams) || line.grams <= 0) return null;
  return Object.fromEntries(nutrientFields.map(([key]) => [key, food.nutrientsPer100g[key] === null
    ? null : Math.round((food.nutrientsPer100g[key] * line.grams / 100 + Number.EPSILON) * 100) / 100]));
}
function sumRows(rows) {
  if (!rows.length) return null;
  const values = rows.map(rowNutrients);
  if (values.some(value => !value)) return null;
  return Object.fromEntries(nutrientFields.map(([key]) => [key, values.every(value => value[key] !== null)
    ? Math.round((values.reduce((sum,value) => sum + value[key], 0) + Number.EPSILON) * 100) / 100 : null]));
}
function updateNutrition(target) {
  const day = target?.closest?.('.day');
  const cards = target ? (day ? [day] : []) : document.querySelectorAll('.day');
  cards.forEach(card => {
    const dailyRows = [];
    card.querySelectorAll('.meal-editor').forEach(editor => {
      const mainRows = [...editor.querySelectorAll('.main-items .food-row')];
      dailyRows.push(...mainRows);
      const ids = mainRows.map(row => ({ id: rowFoodId(row), name: row.querySelector('[data-food-name]').value.trim() })).filter(item => item.id);
      editor.querySelectorAll('.alternative-items .food-row').forEach(row => {
        const select = row.querySelector('[data-replaces]');
        const chosen = select.dataset.pendingValue || select.value;
        select.replaceChildren(new Option('Substitui…', ''));
        ids.forEach(item => select.add(new Option(item.name, item.id)));
        select.value = chosen;
        if (select.value !== chosen) select.value = '';
        delete select.dataset.pendingValue;
      });
      editor.querySelectorAll('.food-row').forEach(row => { row.querySelector('.food-row-nutrients').textContent = formatNutrients(rowNutrients(row)); });
      editor.querySelector('.meal-nutrients').textContent = `Por pessoa na refeição: ${formatNutrients(sumRows(mainRows))}`;
    });
    const complete = [...card.querySelectorAll('.meal-editor')].every(editor => editor.querySelector('.main-items .food-row'));
    card.querySelector('.day-nutrients').textContent = `Por pessoa no dia: ${formatNutrients(complete ? sumRows(dailyRows) : null)}`;
  });
}
function addFoodRow(editor, line = {}, alternative = false) {
  const row = document.createElement('div');
  row.className = 'food-row';
  row.dataset.alternative = String(alternative);
  row.dataset.foodId = line.foodId || '';
  if (line.nutrients) {
    row.dataset.snapshotFoodId = line.foodId;
    row.dataset.snapshotGrams = line.grams;
    row.dataset.snapshotNutrients = JSON.stringify(line.nutrients);
    row.dataset.snapshotPer100g = JSON.stringify(line.nutrientsPer100g || {});
  }
  const foodLabel = document.createElement('label');
  foodLabel.textContent = alternative ? 'Alimento substituto' : 'Alimento / ingrediente';
  const input = document.createElement('input');
  input.dataset.foodName = 'true';
  input.readOnly = true;
  input.placeholder = 'Selecione na base da organização';
  input.value = foodCatalog.get(line.foodId) ? foodDisplay(foodCatalog.get(line.foodId)) : (line.foodName || '');
  foodLabel.append(input);
  const choose = document.createElement('button');
  choose.type = 'button'; choose.textContent = 'Selecionar alimento';
  choose.addEventListener('click', () => openFoodPicker(row));
  const gramsLabel = document.createElement('label');
  gramsLabel.textContent = 'Porção comestível (g)';
  const grams = document.createElement('input');
  grams.type = 'number'; grams.min = '0.1'; grams.max = '5000'; grams.step = '0.1'; grams.dataset.grams = 'true';
  grams.value = line.grams ?? '';
  gramsLabel.append(grams);
  row.append(foodLabel, choose, gramsLabel);
  if (alternative) {
    const replaceLabel = document.createElement('label');
    replaceLabel.textContent = 'Substitui qual alimento?';
    const replace = document.createElement('select');
    replace.dataset.replaces = 'true';
    replace.add(new Option('Substitui…', ''));
    replace.dataset.pendingValue = line.replacesFoodId || '';
    replaceLabel.append(replace);
    row.append(replaceLabel);
  }
  const remove = document.createElement('button');
  remove.type = 'button'; remove.textContent = 'Remover';
  remove.addEventListener('click', () => { row.remove(); markDirty(); updateNutrition(); renderFoodPlanning(); });
  row.append(remove);
  const nutrients = document.createElement('small');
  nutrients.className = 'food-row-nutrients';
  row.append(nutrients);
  const meta = document.createElement('small');
  meta.className = 'food-row-meta';
  const food = foodCatalog.get(line.foodId);
  meta.textContent = food ? `Base: ${food.fonte || 'não informada'}${food.codigoTaco ? ` · TACO ${food.codigoTaco}` : ''} · ${food.referencia || 'sem referência'} · ${food.categoria || 'sem categoria'} · ${food.unidadePadrao || 'sem unidade'} (${formatNumber(food.gramasPorUnidade)} g/unid.)` : (line.source ? `Base: ${line.source} · ${line.reference || 'sem referência'}` : 'Selecione um alimento cadastrado.');
  row.append(meta);
  editor.querySelector(alternative ? '.alternative-items' : '.main-items').append(row);
}
function technicalEditor(key, technical = {}) {
  const editor = document.createElement('div');
  editor.className = 'meal-editor';
  editor.dataset.technical = key;
  const main = document.createElement('div'); main.className = 'main-items';
  const alternatives = document.createElement('div'); alternatives.className = 'alternative-items';
  const mainTitle = document.createElement('strong'); mainTitle.className = 'technical-heading'; mainTitle.textContent = 'Alimentos e porções';
  const alternativeTitle = document.createElement('strong'); alternativeTitle.className = 'technical-heading'; alternativeTitle.textContent = 'Substituições técnicas';
  const add = document.createElement('button');
  add.type = 'button'; add.textContent = '+ Alimento';
  add.addEventListener('click', () => { addFoodRow(editor); markDirty(); updateNutrition(); });
  const addAlternative = document.createElement('button');
  addAlternative.type = 'button'; addAlternative.textContent = '+ Substituição';
  addAlternative.addEventListener('click', () => { addFoodRow(editor, {}, true); markDirty(); updateNutrition(); });
  const total = document.createElement('p'); total.className = 'meal-nutrients';
  editor.append(mainTitle, main, add, alternativeTitle, alternatives, addAlternative, total);
  (technical.items || []).forEach(line => addFoodRow(editor, line));
  (technical.alternatives || []).forEach(line => addFoodRow(editor, line, true));
  return editor;
}

async function loadFoods() {
  const status = document.getElementById('catalog-status');
  try {
    const result = await request(`/api/menus/${encodeURIComponent(institutionId)}/foods`);
    if (result.organization !== menu.organization || !Array.isArray(result.foods)) throw new Error('Base de alimentos incompatível.');
    foodCatalog = new Map(result.foods.map(food => [food.id, food]));
    status.textContent = `${result.foods.length} alimentos da ${menu.organization} disponíveis. Valores por 100 g; confira fonte, preparo e gramatura.`;
    document.querySelectorAll('.food-row').forEach(row => {
      const food = foodCatalog.get(rowFoodId(row));
      if (food) row.querySelector('[data-food-name]').value = foodDisplay(food);
    });
    const changed = [...document.querySelectorAll('.food-row')].filter(row => {
      const food = foodCatalog.get(rowFoodId(row));
      return row.dataset.snapshotPer100g && (!food || JSON.stringify(food.nutrientsPer100g) !== row.dataset.snapshotPer100g);
    });
    if (changed.length) {
      status.textContent += ` ${changed.length} item(ns) mudaram ou saíram da base desde o último salvamento. Revise e salve novamente.`;
      if (menu?.status === 'approved') markDirty();
    }
    updateNutrition();
    renderFoodPlanning();
  } catch (error) {
    status.textContent = `Base nutricional indisponível: ${error.message} A composição técnica requer a integração ativa com o TratamentoWeb.`;
  }
}

function renderFoodResults() {
  const simplify = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
  const query = simplify(document.getElementById('food-search').value.trim());
  const terms = query.split(/[^a-z0-9]+/).filter(term => term.length > 2 && !['com','sem','dos','das','uma','para'].includes(term));
  const matches = [...foodCatalog.values()].filter(food => {
    const haystack = simplify(`${food.nome} ${food.categoria} ${food.codigoTaco || ''}`);
    return !query || haystack.includes(query) || (terms.length > 1 && terms.some(term => haystack.includes(term)));
  });
  document.getElementById('food-picker-count').textContent = `${matches.length} resultado(s); exibindo até 60. Preparações compostas, como café com leite, exigem selecionar cada ingrediente e informar sua gramatura.`;
  const results = document.getElementById('food-results');
  results.replaceChildren();
  matches.slice(0, 60).forEach(food => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'food-result';
    const title = document.createElement('strong'); title.textContent = food.nome;
    const meta = document.createElement('small'); meta.textContent = `${food.categoria || 'Sem categoria'} · ${food.fonte || 'Fonte não informada'}${food.codigoTaco ? ` · TACO ${food.codigoTaco}` : ''} · ${food.referencia || 'Sem referência'}`;
    const numbers = document.createElement('small'); numbers.textContent = `Por 100 g: ${formatNutrients(food.nutrientsPer100g)}`;
    button.append(title, meta, numbers);
    button.addEventListener('click', () => {
      if (!pickingRow?.isConnected) return;
      pickingRow.dataset.foodId = food.id;
      pickingRow.querySelector('[data-food-name]').value = foodDisplay(food);
      pickingRow.querySelector('.food-row-meta').textContent = `Base: ${food.fonte || 'não informada'}${food.codigoTaco ? ` · TACO ${food.codigoTaco}` : ''} · ${food.referencia || 'sem referência'} · ${food.categoria || 'sem categoria'} · ${food.unidadePadrao || 'sem unidade'} (${formatNumber(food.gramasPorUnidade)} g/unid.)`;
      document.getElementById('food-picker').close();
      markDirty(); updateNutrition(); renderFoodPlanning();
    });
    results.append(button);
  });
}

function openFoodPicker(row) {
  if (!foodCatalog.size) { setMessage('A base de alimentos da instituição está indisponível. Tente recarregar a página.', true); return; }
  pickingRow = row;
  document.getElementById('food-search').value = '';
  renderFoodResults();
  document.getElementById('food-picker').showModal();
  document.getElementById('food-search').focus();
}
document.getElementById('food-search').addEventListener('input', renderFoodResults);
document.getElementById('food-picker-close').addEventListener('click', () => document.getElementById('food-picker').close());

function makeAdaptation(record = {}) {
  const row = document.createElement('div');
  row.className = 'adaptation';
  for (const [key,label,limit] of [['patientLogin','Login do residente',128],['specialDiet','Dieta especial prescrita',500],['texture','Consistência prescrita',120],['risks','Condições a observar',600],['substitutions','Substituições individuais',1000]]) {
    const wrapper = document.createElement('label');
    wrapper.textContent = label;
    const input = ['specialDiet','risks','substitutions'].includes(key) ? document.createElement('textarea') : document.createElement('input');
    input.dataset.key = key;
    input.maxLength = limit;
    input.value = record[key] || '';
    wrapper.append(input);
    row.append(wrapper);
  }
  for (const [key,label] of [['residenceConfirmed','Reside na Geronvida'],['dietOrderConfirmed','Prescrição atual conferida']]) {
    const wrapper = document.createElement('label');
    wrapper.className = 'adaptation-check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.key = key;
    input.checked = record[key] === true;
    wrapper.append(input, document.createTextNode(label));
    row.append(wrapper);
  }
  const reviewed = document.createElement('label');
  reviewed.textContent = 'Data da conferência';
  const reviewedInput = document.createElement('input');
  reviewedInput.type = 'date';
  reviewedInput.dataset.key = 'reviewedAt';
  reviewedInput.value = record.reviewedAt || '';
  reviewed.append(reviewedInput);
  row.append(reviewed);
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'Remover';
  remove.addEventListener('click', () => { row.remove(); markDirty(); });
  row.append(remove);
  document.getElementById('adaptations').append(row);
}

function markDirty(event) {
  if (['operations-period','menu-view','menu-presentation'].includes(event?.target?.id)) return;
  if (menu?.status === 'approved' && !dirty) {
    menu.status = 'draft';
    document.getElementById('menu-status').value = event?.target?.id === 'menu-status' && event.target.value === 'ready_for_review'
      ? 'ready_for_review' : 'draft';
    document.getElementById('reviewed-at').value = '';
    for (const id of ['nutrient-confirmed','allergies-confirmed','orders-confirmed','roster-confirmed']) {
      document.getElementById(id).checked = false;
    }
    setMessage('A revisão anterior foi retirada após a alteração. Confira novamente antes de registrar a revisão.');
  }
  dirty = true;
  document.getElementById('save-state').textContent = 'Alterações não salvas';
  document.getElementById('operations-status').textContent = 'Dados alterados. Salve para atualizar o orçamento e o estoque.';
}

function collectFoodPlanning() {
  return Object.fromEntries([...document.querySelectorAll('#food-planning-rows tr')].map(row => [row.dataset.foodId, {
    pricePerKg: row.querySelector('[data-price]').value === '' ? null : Number(row.querySelector('[data-price]').value),
    stockKg: row.querySelector('[data-stock]').value === '' ? null : Number(row.querySelector('[data-stock]').value),
    yieldPercent: Number(row.querySelector('[data-yield]').value),
  }]));
}

function plannedFoodName(foodId) {
  const catalogName = foodCatalog.get(foodId)?.nome;
  if (catalogName) return catalogName;
  const row = [...document.querySelectorAll('.food-row')].find(item => rowFoodId(item) === foodId);
  return row?.querySelector('[data-food-name]')?.value || foodId;
}

function renderFoodPlanning() {
  const current = { ...(menu?.foodPlanning || {}), ...collectFoodPlanning() };
  const ids = new Set([...document.querySelectorAll('.main-items .food-row, .alternative-items .food-row')].map(rowFoodId).filter(Boolean));
  const body = document.getElementById('food-planning-rows');
  body.replaceChildren();
  [...ids].sort((a,b) => plannedFoodName(a).localeCompare(plannedFoodName(b), 'pt-BR')).forEach(foodId => {
    const row = document.createElement('tr'); row.dataset.foodId = foodId;
    const name = document.createElement('td'); name.textContent = plannedFoodName(foodId);
    row.append(name);
    for (const [key, value, min, max] of [['price',current[foodId]?.pricePerKg ?? '',0,10000],['stock',current[foodId]?.stockKg ?? '',0,100000],['yield',current[foodId]?.yieldPercent ?? 100,0.1,100]]) {
      const cell = document.createElement('td'); const input = document.createElement('input');
      input.type = 'number'; input.min = String(min); input.max = String(max); input.step = key === 'yield' ? '0.1' : '0.01';
      input.dataset[key] = 'true'; input.value = value;
      input.setAttribute('aria-label', `${{price:'Preço por kg',stock:'Estoque em kg',yield:'Rendimento percentual'}[key]} de ${name.textContent}`);
      cell.append(input); row.append(cell);
    }
    body.append(row);
  });
}

function renderOperations() {
  if (!operations) return;
  const picker = document.getElementById('operations-period');
  const selected = picker.value;
  picker.replaceChildren(new Option('Mês completo', 'month'));
  operations.weekly.forEach(week => picker.add(new Option(`Semana ${week.week}: ${week.from.slice(8)}/${week.from.slice(5,7)} a ${week.to.slice(8)}/${week.to.slice(5,7)}`, `week-${week.week}`)));
  operations.daily.forEach(day => picker.add(new Option(new Intl.DateTimeFormat('pt-BR',{weekday:'short',day:'2-digit',month:'2-digit',timeZone:'UTC'}).format(new Date(`${day.date}T12:00:00Z`)), day.date)));
  picker.value = [...picker.options].some(option => option.value === selected) ? selected : 'month';
  const period = picker.value === 'month' ? operations.monthly : picker.value.startsWith('week-')
    ? operations.weekly[Number(picker.value.slice(5)) - 1] : operations.daily.find(day => day.date === picker.value);
  if (!period) return;
  const money = value => value === null || value === undefined ? 'Pendente' : Number(value).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
  document.getElementById('operations-people').textContent = `${period.residentMeals} + ${period.staffMeals}`;
  document.getElementById('operations-cost').textContent = money(period.cost);
  document.getElementById('operations-purchase').textContent = money(period.purchaseCost);
  document.getElementById('operations-balance').textContent = picker.value === 'month' ? money(period.budgetBalance) : 'Ver mês';
  document.getElementById('operations-status').textContent = `${period.adjustments} substituição(ões) técnicas · ${period.specialDietResidentDays} residente-dia em dieta especial · ${period.unmappedMeals} refeição(ões) sem composição · ${period.missingCensus} censo(s) pendente(s) · ${period.missingPrices} preço(s) pendente(s) · ${period.missingStock} estoque(s) pendente(s) · ${period.unappliedAdjustments} ajuste(s) acima do censo. Mapa: ${operations.dietMapStatus === 'missing' ? 'não cadastrado' : operations.dietMapStatus}.`;
  const body = document.getElementById('operations-foods'); body.replaceChildren();
  period.foods.forEach(food => {
    const row = document.createElement('tr');
    const values = [plannedFoodName(food.foodId), formatNumber(food.edibleGrams / 1000), formatNumber(food.purchaseKg), money(food.cost), formatNumber(food.toBuyKg), money(food.purchaseCost)];
    values.forEach(value => { const cell = document.createElement('td'); cell.textContent = value; row.append(cell); });
    body.append(row);
  });
  const weeks = document.getElementById('operations-weeks'); weeks.replaceChildren();
  operations.weekly.forEach(week => {
    const row = document.createElement('tr');
    [`Semana ${week.week} (${week.from.slice(8)}–${week.to.slice(8)})`,week.days,week.residentMeals,week.staffMeals,week.adjustments,money(week.cost),money(week.purchaseCost)].forEach(value => {
      const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
    }); weeks.append(row);
  });
}

async function loadOperations() {
  try {
    const result = await request(`${endpoint}/operations`);
    if (result.menuRevision !== revision) { document.getElementById('operations-status').textContent = 'Salve as alterações para atualizar o planejamento operacional.'; return; }
    operations = result.operations;
    renderOperations();
    renderMenuBoard();
  } catch(error) { document.getElementById('operations-status').textContent = error.message; }
}

function fillForm() {
  document.getElementById('institution-name').value = menu.institutionName || institutionId;
  document.getElementById('organization-id').value = menu.organization;
  const formattedMonth = new Intl.DateTimeFormat('pt-BR',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(`${month}-01T12:00:00Z`));
  document.getElementById('month-display').value = formattedMonth;
  document.getElementById('menu-heading-context').textContent = `${menu.institutionName} · ${menu.organization}`;
  document.getElementById('menu-heading-month').textContent = `${formattedMonth} · seis refeições diárias · planejamento institucional`;
  document.getElementById('planning-title').textContent = `Planejamento dos ${menu.days.length} dias`;
  document.getElementById('historical-notice').hidden = institutionId !== 'geronvida';
  document.getElementById('reference-audience').hidden = institutionId !== 'geronvida';
  document.getElementById('food-picker-title').textContent = `Selecionar alimento da ${menu.organization}`;
  document.title = `Cardápio mensal · ${menu.institutionName} · OCTN`;
  const mapHref = `./mapa-dietas.html?institution=${encodeURIComponent(institutionId)}&month=${encodeURIComponent(month)}`;
  document.getElementById('diet-map-link').href = mapHref;
  document.querySelector('.kitchen-documents a[href="./mapa-dietas.html"]').href = mapHref;
  document.querySelectorAll('.kitchen-documents a[href^="./documentos-cozinha.html"]').forEach(link => {
    const section = link.hash;
    link.href = `./documentos-cozinha.html?institution=${encodeURIComponent(institutionId)}&month=${encodeURIComponent(month)}${section}`;
  });
  document.getElementById('menu-status').value = menu.status || 'draft';
  document.getElementById('substitutions').value = menu.substitutions || '';
  document.getElementById('operational-notes').value = menu.operationalNotes || '';
  document.getElementById('monthly-budget').value = menu.monthlyBudget ?? '';
  document.getElementById('stock-checked-at').value = menu.stockCheckedAt || '';
  document.getElementById('nutritionist').value = menu.review?.nutritionist || '';
  document.getElementById('crn').value = menu.review?.crn || '';
  document.getElementById('reviewed-at').value = (menu.review?.reviewedAt || '').slice(0,10);
  document.getElementById('nutrient-confirmed').checked = menu.review?.nutrientAnalysisConfirmed === true;
  document.getElementById('allergies-confirmed').checked = menu.review?.allergiesConfirmed === true;
  document.getElementById('orders-confirmed').checked = menu.review?.dietOrdersConfirmed === true;
  document.getElementById('roster-confirmed').checked = menu.review?.rosterConfirmed === true;
  const weeks = document.getElementById('weeks');
  weeks.replaceChildren();
  const view = document.getElementById('menu-view');
  view.replaceChildren(new Option('Mês inteiro', 'month'));
  for (let start = 0; start < menu.days.length; start += 7) {
    const group = menu.days.slice(start,start+7);
    const details = document.createElement('details');
    details.className = 'week';
    details.dataset.week = String(Math.floor(start / 7) + 1);
    view.add(new Option(`Semana ${details.dataset.week}`, `week-${details.dataset.week}`));
    if (start === 0) details.open = true;
    const summary = document.createElement('summary');
    summary.textContent = `Semana ${Math.floor(start/7)+1} · ${group[0].date.slice(8)}/${group[0].date.slice(5,7)} a ${group.at(-1).date.slice(8)}/${group.at(-1).date.slice(5,7)}`;
    details.append(summary);
    const content = document.createElement('div');
    content.className = 'week-content';
    for (const day of group) {
      const card = document.createElement('div');
      card.className = 'day';
      card.dataset.date = day.date;
      const heading = document.createElement('h3');
      heading.textContent = new Intl.DateTimeFormat('pt-BR',{weekday:'long',day:'2-digit',month:'long',timeZone:'UTC'}).format(new Date(`${day.date}T12:00:00Z`));
      card.append(heading);
      const meals = document.createElement('div');
      meals.className = 'meals';
      mealKeys.forEach((key,index) => {
        const mealCard = document.createElement('section');
        mealCard.className = 'meal-card';
        mealCard.dataset.mealKey = key;
        const title = document.createElement('h4');
        title.textContent = mealLabels[index];
        const label = document.createElement('label');
        label.textContent = 'Preparação / descrição para a cozinha';
        const textarea = document.createElement('textarea');
        textarea.dataset.meal = key;
        textarea.maxLength = 500;
        textarea.value = day[key] || '';
        label.append(textarea);
        mealCard.append(title, technicalEditor(key, day.technical?.[key]), label);
        const counts = document.createElement('div');
        counts.className = 'meal-servings';
        for (const [kind, caption] of [['residents', 'Residentes'], ['staff', 'Funcionários']]) {
          const wrapper = document.createElement('label');
          wrapper.textContent = caption;
          const input = document.createElement('input');
          input.type = 'number'; input.min = '0'; input.max = '1000'; input.step = '1';
          input.dataset.servings = kind;
          input.value = day.servings?.[key]?.[kind] ?? 0;
          wrapper.append(input); counts.append(wrapper);
        }
        mealCard.append(counts);
        meals.append(mealCard);
      });
      card.append(meals);
      const dayNutrients = document.createElement('p');
      dayNutrients.className = 'day-nutrients';
      card.append(dayNutrients);
      content.append(card);
      view.add(new Option(new Intl.DateTimeFormat('pt-BR',{weekday:'short',day:'2-digit',month:'2-digit',timeZone:'UTC'}).format(new Date(`${day.date}T12:00:00Z`)), day.date));
    }
    details.append(content);
    weeks.append(details);
  }
  document.getElementById('adaptations').replaceChildren();
  (menu.patientAdaptations || []).forEach(makeAdaptation);
  document.getElementById('day-count').textContent = String(menu.days.length);
  document.getElementById('meal-count').textContent = String(menu.days.length * 6);
  document.getElementById('save-state').textContent = revision ? 'Salvo no sistema' : 'Minuta inicial';
  viewerMode='day';viewerDayIndex=0;viewerWeek=1;
  updateNutrition();
  renderFoodPlanning();
  dirty = false;
  applyMenuView();
  workspace.hidden = false;
  document.getElementById('save-menu').disabled = false;
  for (const id of ['print-day','print-week','print-month']) document.getElementById(id).disabled = false;
  document.querySelectorAll('.plan-pdf').forEach(button => { button.disabled = false; });
}

function applyMenuView() {
  const selected = document.getElementById('menu-view').value;
  document.body.classList.toggle('kitchen-view', document.getElementById('menu-presentation').value === 'kitchen');
  document.querySelectorAll('#weeks .week').forEach(week => {
    const matchingDay = selected !== 'month' && !selected.startsWith('week-') && !!week.querySelector(`.day[data-date="${selected}"]`);
    week.hidden = selected !== 'month' && selected !== `week-${week.dataset.week}` && !matchingDay;
    if (!week.hidden && selected !== 'month') week.open = true;
    week.querySelectorAll('.day').forEach(day => { day.hidden = matchingDay && day.dataset.date !== selected; });
  });
  renderMenuBoard();
}

function collect() {
  const days = [...document.querySelectorAll('.day')].map(card => Object.fromEntries([
    ['date',card.dataset.date],
    ...mealKeys.map(key => [key,card.querySelector(`[data-meal="${key}"]`).value.trim()]),
    ['technical', Object.fromEntries(mealKeys.map(key => {
      const editor = card.querySelector(`[data-technical="${key}"]`);
      return [key, {
        items: [...editor.querySelectorAll('.main-items .food-row')].map(rowData),
        alternatives: [...editor.querySelectorAll('.alternative-items .food-row')].map(rowData),
      }];
    }))],
    ['servings', Object.fromEntries(mealKeys.map(key => {
      const cardForMeal = card.querySelector(`[data-technical="${key}"]`).closest('.meal-card');
      return [key, {
        residents: Number(cardForMeal.querySelector('[data-servings="residents"]').value),
        staff: Number(cardForMeal.querySelector('[data-servings="staff"]').value),
      }];
    }))],
  ]));
  const patientAdaptations = [...document.querySelectorAll('.adaptation')].map(row => Object.fromEntries(
    ['patientLogin','specialDiet','texture','risks','substitutions','reviewedAt'].map(key => [key,row.querySelector(`[data-key="${key}"]`).value.trim()])
      .concat(['residenceConfirmed','dietOrderConfirmed'].map(key => [key,row.querySelector(`[data-key="${key}"]`).checked]))
  )).filter(row => row.patientLogin);
  return {
    institutionId, institutionName:document.getElementById('institution-name').value.trim(), organization:menu.organization, month,
    status:document.getElementById('menu-status').value, days,
    monthlyBudget: document.getElementById('monthly-budget').value === '' ? null : Number(document.getElementById('monthly-budget').value),
    stockCheckedAt: document.getElementById('stock-checked-at').value,
    foodPlanning: collectFoodPlanning(),
    substitutions:document.getElementById('substitutions').value.trim(), operationalNotes:document.getElementById('operational-notes').value.trim(),
    patientAdaptations,
    review:{nutritionist:document.getElementById('nutritionist').value.trim(),crn:document.getElementById('crn').value.trim(),reviewedAt:document.getElementById('reviewed-at').value,nutrientAnalysisConfirmed:document.getElementById('nutrient-confirmed').checked,allergiesConfirmed:document.getElementById('allergies-confirmed').checked,dietOrdersConfirmed:document.getElementById('orders-confirmed').checked,rosterConfirmed:document.getElementById('roster-confirmed').checked},
  };
}

function displayDate(date, options = { weekday:'long', day:'numeric', month:'long', year:'numeric' }) {
  return new Intl.DateTimeFormat('pt-BR',{...options,timeZone:'UTC'}).format(new Date(`${date}T12:00:00Z`));
}

function menuWeeks(days = menu?.days || []) {
  const weeks = [];
  for (let start = 0; start < days.length; start += 7) weeks.push(days.slice(start,start + 7));
  return weeks;
}

function addEditButton(container, date, key) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'meal-edit-button'; button.textContent = 'Editar refeição';
  button.addEventListener('click', () => openMealEditor(date,key));
  container.append(button);
}

function addMealDescription(container, key, value) {
  const line = document.createElement('p'); line.className = 'menu-meal-line';
  const label = document.createElement('strong'); label.textContent = mealLabels[mealKeys.indexOf(key)];
  const text = document.createElement('span'); text.textContent = value || 'Preparação pendente';
  line.append(label,text); container.append(line);
}

function renderMealCard(day, key, showIngredients = true) {
  const card = document.createElement('article'); card.className = 'visual-meal-card';
  const heading = document.createElement('h3'); heading.textContent = mealLabels[mealKeys.indexOf(key)]; card.append(heading);
  const description = document.createElement('p'); description.className = 'visual-meal-description'; description.textContent = day[key] || 'Preparação pendente'; card.append(description);
  const count = day.servings?.[key] || { residents:0, staff:0 };
  const servings = document.createElement('p'); servings.className = 'meal-count-line'; servings.textContent = `${count.residents + count.staff} porções · ${count.residents} residentes · ${count.staff} funcionários`; card.append(servings);
  if (showIngredients) {
    const items = day.technical?.[key]?.items || [];
    const list = document.createElement('ul'); list.className = 'visual-ingredient-list';
    for (const item of items) {
      const row = document.createElement('li');
      const name = item.foodName || foodCatalog.get(item.foodId)?.nome || item.foodId;
      row.textContent = `${name} · ${formatNumber(item.grams)} g por pessoa`;
      list.append(row);
    }
    if (!items.length) { const empty=document.createElement('li'); empty.textContent='Alimentos e gramaturas pendentes'; list.append(empty); }
    card.append(list);
  }
  addEditButton(card,day.date,key);
  return card;
}

function renderBaseFoods(period) {
  const container=document.getElementById('base-foods-view');
  container.replaceChildren();
  if (dirty) {
    document.getElementById('base-status').textContent='Salve as alterações para recalcular os totais.';
    return;
  }
  if (!period) {
    document.getElementById('base-status').textContent='Calculando…';
    return;
  }
  document.getElementById('base-status').textContent=`${period.foods.length} alimentos · ${period.residentMeals + period.staffMeals} porções no período`;
  if (!period.foods.length) {
    const empty=document.createElement('p'); empty.className='empty-state'; empty.textContent='Ainda não há alimentos técnicos cadastrados neste período.'; container.append(empty); return;
  }
  const table=document.createElement('table'); table.className='base-food-table';
  const head=document.createElement('thead'); const header=document.createElement('tr');
  for(const label of ['Alimento','Peso comestível','Quantidade de compra']){const cell=document.createElement('th');cell.textContent=label;header.append(cell);}head.append(header);table.append(head);
  const body=document.createElement('tbody');
  for(const food of period.foods){
    const row=document.createElement('tr');
    const name=document.createElement('th');name.scope='row';name.textContent=plannedFoodName(food.foodId);
    const edible=document.createElement('td');edible.textContent=`${formatNumber(food.edibleGrams/1000)} kg`;
    const buy=document.createElement('td');buy.textContent=`${formatNumber(food.purchaseKg)} kg`;
    row.append(name,edible,buy);body.append(row);
  }
  table.append(body);container.append(table);
}

function renderMenuBoard() {
  if (!menu?.days?.length) return;
  viewerDayIndex=Math.max(0,Math.min(viewerDayIndex,menu.days.length-1));
  const weeks=menuWeeks(); viewerWeek=Math.max(1,Math.min(viewerWeek,weeks.length));
  document.querySelectorAll('.view-tabs [data-view]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.view===viewerMode)));
  document.getElementById('view-prev').disabled=viewerMode==='day';
  document.getElementById('view-next').disabled=viewerMode==='month';
  const title=document.getElementById('current-view-title');
  title.textContent=viewerMode==='day'?'Cardápio diário':viewerMode==='week'?'Cardápio semanal':'Cardápio mensal';
  const picker=document.getElementById('period-select');
  const pickerLabel=document.getElementById('period-label');
  picker.replaceChildren();
  let period=null;
  if(viewerMode==='day'){
    pickerLabel.firstChild.textContent='Dia';
    menu.days.forEach((day,index)=>picker.add(new Option(displayDate(day.date,{weekday:'short',day:'2-digit',month:'long'}),String(index))));
    picker.value=String(viewerDayIndex);
    period=operations?.daily[viewerDayIndex];
  }else if(viewerMode==='week'){
    pickerLabel.firstChild.textContent='Semana';
    weeks.forEach((group,index)=>picker.add(new Option(`Semana ${index+1} · ${group[0].date.slice(8)}/${group[0].date.slice(5,7)}–${group.at(-1).date.slice(8)}/${group.at(-1).date.slice(5,7)}`,String(index+1))));
    picker.value=String(viewerWeek);
    period=operations?.weekly[viewerWeek-1];
  }else{
    pickerLabel.firstChild.textContent='Mês';
    picker.add(new Option(displayDate(`${menu.month}-01`,{month:'long',year:'numeric'}),menu.month));picker.value=menu.month;picker.disabled=true;
    period=operations?.monthly;
  }
  if(viewerMode!=='month')picker.disabled=false;
  const board=document.getElementById('cardapio-board');board.replaceChildren();
  if(viewerMode==='day'){
    const day=menu.days[viewerDayIndex];
    const heading=document.createElement('p');heading.className='period-subheading';heading.textContent=displayDate(day.date);board.append(heading);
    const grid=document.createElement('div');grid.className='daily-meal-grid';mealKeys.forEach(key=>grid.append(renderMealCard(day,key)));board.append(grid);
  }else if(viewerMode==='week'){
    const group=weeks[viewerWeek-1]||[];
    const list=document.createElement('div');list.className='weekly-menu-list';
    group.forEach(day=>{
      const article=document.createElement('article');article.className='weekly-menu-day';
      const heading=document.createElement('h3');heading.textContent=displayDate(day.date);article.append(heading);
      for(const key of mealKeys){
        const row=document.createElement('div');row.className='weekly-menu-meal';
        addMealDescription(row,key,day[key]);addEditButton(row,day.date,key);article.append(row);
      }
      list.append(article);
    });board.append(list);
  }else{
    const grid=document.createElement('div');grid.className='monthly-menu-grid';
    menu.days.forEach((day,index)=>{
      const article=document.createElement('article');article.className='monthly-menu-day';
      const open=document.createElement('button');open.type='button';open.className='month-date-button';open.textContent=displayDate(day.date,{weekday:'short',day:'2-digit',month:'short'});open.addEventListener('click',()=>{viewerDayIndex=index;setViewerMode('day');});article.append(open);
      const preview=document.createElement('div');preview.className='month-day-preview';
      for(const key of ['breakfast','lunch','dinner'])addMealDescription(preview,key,day[key]);
      article.append(preview);
      const details=document.createElement('details');const summary=document.createElement('summary');summary.textContent='Ver as 6 refeições';details.append(summary);
      for(const key of mealKeys){const row=document.createElement('div');row.className='monthly-menu-meal';addMealDescription(row,key,day[key]);addEditButton(row,day.date,key);details.append(row);}
      article.append(details);grid.append(article);
    });board.append(grid);
  }
  document.getElementById('base-title').textContent=viewerMode==='day'?'Alimentos e quantidades do dia':viewerMode==='week'?'Alimentos e quantidades da semana':'Alimentos e quantidades do mês';
  renderBaseFoods(period);
}

function setViewerMode(mode) {
  if(!['day','week','month'].includes(mode))return;
  if(mode==='week'&&viewerMode==='day')viewerWeek=Math.floor(viewerDayIndex/7)+1;
  if(mode==='day'&&viewerMode==='week')viewerDayIndex=Math.min(menu.days.length-1,(viewerWeek-1)*7);
  viewerMode=mode;renderMenuBoard();
}

function openMealEditor(date,key) {
  document.getElementById('menu-view').value=date;applyMenuView();
  const source=document.querySelector(`.day[data-date="${date}"]`);
  const meal=source?.querySelectorAll('.meal-card')[mealKeys.indexOf(key)];
  if(!meal)return;
  document.querySelectorAll('.day.editor-day').forEach(day=>day.classList.remove('editor-day'));
  document.querySelectorAll('.meal-card.editor-meal').forEach(card=>card.classList.remove('editor-meal'));
  source.classList.add('editor-day');meal.classList.add('editor-meal');
  document.getElementById('meal-edit-title').textContent=`${mealLabels[mealKeys.indexOf(key)]} · ${displayDate(date)}`;
  const dialog=document.getElementById('meal-edit-dialog');dialog.showModal();
}

function syncSavedNutrition() {
  menu.days.forEach(day => {
    const card = [...document.querySelectorAll('.day')].find(item => item.dataset.date === day.date);
    if (!card) return;
    mealKeys.forEach(key => {
      const editor = card.querySelector(`[data-technical="${key}"]`);
      for (const [selector, lines] of [['.main-items .food-row', day.technical?.[key]?.items || []], ['.alternative-items .food-row', day.technical?.[key]?.alternatives || []]]) {
        [...editor.querySelectorAll(selector)].forEach((row, index) => {
          const line = lines[index];
          if (!line?.nutrients) return;
          row.dataset.snapshotFoodId = line.foodId;
          row.dataset.snapshotGrams = line.grams;
          row.dataset.snapshotNutrients = JSON.stringify(line.nutrients);
          row.dataset.snapshotPer100g = JSON.stringify(line.nutrientsPer100g || {});
        });
      }
    });
  });
  updateNutrition();
  renderFoodPlanning();
    renderMenuBoard();
}

function printMealCell(date, key, description) {
  if (document.getElementById('menu-presentation').value === 'kitchen') return esc(description || 'Preparação pendente');
  const card = [...document.querySelectorAll('.day')].find(day => day.dataset.date === date);
  const editor = card?.querySelector(`[data-technical="${key}"]`);
  const items = [...(editor?.querySelectorAll('.main-items .food-row') || [])];
  const alternatives = [...(editor?.querySelectorAll('.alternative-items .food-row') || [])];
  const line = row => `<div class="print-food"><strong>${esc(row.querySelector('[data-food-name]').value || 'Alimento pendente')} · ${esc(row.querySelector('[data-grams]').value || '—')} g</strong><br>${esc(formatNutrients(rowNutrients(row)))}<br><small>${esc(row.querySelector('.food-row-meta')?.textContent || '')}</small></div>`;
  const main = items.length ? items.map(line).join('') : '<em>Composição técnica pendente</em>';
  const alternates = alternatives.length ? `<div class="print-alternatives"><strong>Substituições previstas</strong>${alternatives.map(row => `<p>Para ${esc(row.querySelector('[data-replaces]').selectedOptions[0]?.textContent || 'alimento pendente')}: ${line(row)}</p>`).join('')}</div>` : '';
  return `${esc(description)}<div class="print-technical">${main}${alternates}<strong>Por pessoa: ${esc(formatNutrients(sumRows(items)))}</strong></div>`;
}

function preparePrint(current, scope) {
  const printView = document.getElementById('print-view');
  printView.innerHTML = '';
  const selectedView = document.getElementById('menu-view').value;
  const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(selectedView) ? selectedView : '';
  const selectedWeek = selectedView.startsWith('week-') ? Number(selectedView.slice(5))
    : selectedDate ? Math.floor(current.days.findIndex(day => day.date === selectedDate) / 7) + 1 : 1;
  const dayIndex = selectedDate ? current.days.findIndex(day => day.date === selectedDate)
    : selectedView.startsWith('week-') ? (selectedWeek - 1) * 7 : 0;
  const start = scope === 'month' ? 0 : scope === 'week' ? (selectedWeek - 1) * 7
    : Math.max(0, dayIndex);
  const group = scope === 'month' ? current.days : current.days.slice(start, scope === 'week' ? start + 7 : start + 1);
  const first = group[0];
  if (!first) return;
  const period = scope === 'month' ? operations?.monthly : scope === 'week' ? operations?.weekly[selectedWeek - 1]
    : operations?.daily.find(day => day.date === first.date);
  const heading=document.createElement('h2');
  const label=scope === 'day' ? `Folha diária · ${first.date.slice(8)}/${first.date.slice(5,7)}/${first.date.slice(0,4)}`
    : scope === 'week' ? `Folha semanal · Semana ${selectedWeek} · ${first.date.slice(8)}/${first.date.slice(5,7)} a ${group.at(-1).date.slice(8)}/${group.at(-1).date.slice(5,7)}`
    : `Folha mensal · ${new Intl.DateTimeFormat('pt-BR',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(`${current.month}-01T12:00:00Z`))}`;
  heading.textContent=`${label} · ${document.getElementById('menu-presentation').value === 'kitchen' ? 'Cozinha' : 'Técnico'}`;
  printView.append(heading);
  const table=document.createElement('table');
  table.innerHTML=`<thead><tr><th>Dia</th>${mealLabels.map(label=>`<th>${esc(label)}</th>`).join('')}</tr></thead><tbody>${group.map(day=>`<tr><td>${esc(day.date.slice(8))}/${esc(day.date.slice(5,7))}<br><small>${document.getElementById('menu-presentation').value === 'kitchen' ? '' : esc([...document.querySelectorAll('.day')].find(card=>card.dataset.date===day.date)?.querySelector('.day-nutrients')?.textContent || '')}</small></td>${mealKeys.map(key=>`<td>${printMealCell(day.date,key,day[key])}<br><small>${esc(day.servings?.[key]?.residents ?? 0)} residentes · ${esc(day.servings?.[key]?.staff ?? 0)} funcionários · ${esc((day.servings?.[key]?.residents ?? 0)+(day.servings?.[key]?.staff ?? 0))} porções</small></td>`).join('')}</tr>`).join('')}</tbody>`;
  printView.append(table);
  const statusNote=document.createElement('p');
  statusNote.className='print-note';
  const statusLabel = {draft:'Minuta',ready_for_review:'Aguardando revisão',approved:'Revisão da consultoria registrada'}[current.status] || current.status;
  statusNote.textContent=`Status: ${statusLabel}. Nutricionista consultora/elaboradora: ${current.review.nutritionist || 'pendente'} · CRN: ${current.review.crn || 'pendente'}. O censo indica porções totais por refeição.`;
  printView.append(statusNote);
  const legalBasis = document.createElement('p');
  legalBasis.className = 'print-note';
  legalBasis.textContent = 'CONSULTORIA NUTRICIONAL: este cardápio é produto de consultoria e não designa a profissional como RT da ILPI/UAN nem equivale à anotação de RT/ARAAN no CRN. A consultora responde pelo serviço técnico que prestou no escopo contratado; a instituição deve manter seu profissional formalmente designado. CLASSIFICAÇÃO: folha de planejamento, sem modelo gráfico imposto. Referências: Resolução CFN nº 600/2018, art. 4º; Resolução CFN nº 795/2024; RDC Anvisa nº 502/2021, arts. 13, 44–46; RDC Anvisa nº 216/2004; Resolução CFN nº 600/2018, Anexo II; Lei Municipal de Salvador nº 9.525/2020, arts. 66, XI, e 79–81; Lei BA nº 14.878/2025, arts. 124–140.';
  printView.append(legalBasis);
  if (operations && !dirty) {
    if (period) {
      const section = document.createElement('section'); section.className = 'print-operations';
      const title = document.createElement('h2'); title.textContent = scope === 'day' ? 'Alimentos e quantidades para preparar hoje'
        : scope === 'week' ? 'Base de alimentos e quantidades da semana' : 'Base de alimentos e quantidades do mês'; section.append(title);
      const intro = document.createElement('p');
      intro.textContent = `${period.residentMeals} porções de residentes · ${period.staffMeals} porções da equipe · ${period.adjustments} substituições aplicadas. `
        + (period.unmappedMeals ? `${period.unmappedMeals} refeição(ões) sem alimentos e gramaturas: o total de produção está incompleto. ` : '')
        + (period.missingCensus ? `${period.missingCensus} censos pendentes. ` : '')
        + `Peso comestível calculado por alimento, com rendimento de compra quando informado.`;
      if (scope === 'month') intro.textContent += ` Inventário conferido em: ${current.stockCheckedAt || 'data pendente'}.`;
      section.append(intro);
      const table = document.createElement('table');
      const header = document.createElement('tr');
      ['Alimento da base','Peso comestível kg','Quantidade de compra kg','Rendimento %','Estoque disponível kg'].forEach(value => { const cell = document.createElement('th'); cell.textContent = value; header.append(cell); });
      const head = document.createElement('thead'); head.append(header); table.append(head);
      const body = document.createElement('tbody');
      period.foods.forEach(food => {
        const row = document.createElement('tr');
        [plannedFoodName(food.foodId),formatNumber(food.edibleGrams / 1000),formatNumber(food.purchaseKg),`${formatNumber(food.yieldPercent)}%`,formatNumber(food.availableStockKg)].forEach(value => {
          const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
        }); body.append(row);
      });
      if (!period.foods.length) {
        const row=document.createElement('tr'); const cell=document.createElement('td'); cell.colSpan=5;
        cell.textContent='Quantidade pendente. Cadastre os alimentos da base e a gramatura comestível por pessoa em cada refeição.';
        row.append(cell); body.append(row);
      }
      table.append(body); section.append(table);
      if (period.foods.length) {
        const prices=document.createElement('p');
        prices.textContent=`Custo dos alimentos: ${period.cost === null ? 'pendente' : period.cost.toLocaleString('pt-BR',{style:'currency',currency:'BRL'})} · Compra após estoque: ${period.purchaseCost === null ? 'pendente' : period.purchaseCost.toLocaleString('pt-BR',{style:'currency',currency:'BRL'})}.`;
        section.append(prices);
      }
      printView.append(section);
    }
  } else if (dirty || !operations) {
    const pending = document.createElement('p'); pending.className = 'print-note';
    pending.textContent = dirty ? 'Quantidades pendentes: salve as alterações para atualizar os cálculos.' : 'Quantidades pendentes: aguardando o cálculo operacional do cardápio.';
    printView.append(pending);
  }
  for (const [heading,value] of [['Substituições gerais',current.substitutions],['Orientações para execução',current.operationalNotes]]) {
    const section = document.createElement('section');
    section.className = 'print-guidance';
    const title = document.createElement('h2');
    title.textContent = heading;
    const content = document.createElement('p');
    content.textContent = value || 'Pendente de revisão.';
    section.append(title,content);
    printView.append(section);
  }
  const privacy = document.createElement('p');
  privacy.className = 'print-note';
  privacy.textContent = 'As adaptações individuais constam apenas no registro profissional restrito. Confirmar o mapa de dietas atualizado antes de servir.';
  printView.append(privacy);
}

document.getElementById('add-adaptation').addEventListener('click',()=>{makeAdaptation();markDirty();});
document.getElementById('apply-audience').addEventListener('click', () => {
  const residents = Number(document.getElementById('all-residents').value);
  const staff = Number(document.getElementById('all-staff').value);
  if (![residents, staff].every(value => Number.isInteger(value) && value >= 0 && value <= 1000)) {
    setMessage('Informe quantidades inteiras entre 0 e 1000.', true); return;
  }
  document.querySelectorAll('[data-servings="residents"]').forEach(input => { input.value = residents; });
  document.querySelectorAll('[data-servings="staff"]').forEach(input => { input.value = staff; });
  markDirty();
  renderMenuBoard();
});
document.getElementById('operations-period').addEventListener('change', renderOperations);
document.getElementById('menu-view').addEventListener('change', applyMenuView);
document.getElementById('menu-presentation').addEventListener('change', applyMenuView);
document.querySelectorAll('.view-tabs [data-view]').forEach(button=>button.addEventListener('click',()=>setViewerMode(button.dataset.view)));
document.getElementById('view-prev').addEventListener('click',()=>setViewerMode(viewerMode==='month'?'week':'day'));
document.getElementById('view-next').addEventListener('click',()=>setViewerMode(viewerMode==='day'?'week':'month'));
document.getElementById('period-select').addEventListener('change',event=>{
  if(viewerMode==='day')viewerDayIndex=Number(event.target.value);
  else if(viewerMode==='week')viewerWeek=Number(event.target.value);
  renderMenuBoard();
});
document.getElementById('period-prev').addEventListener('click',()=>{
  if(viewerMode==='day')viewerDayIndex=Math.max(0,viewerDayIndex-1);
  else if(viewerMode==='week')viewerWeek=Math.max(1,viewerWeek-1);
  renderMenuBoard();
});
document.getElementById('period-next').addEventListener('click',()=>{
  if(viewerMode==='day')viewerDayIndex=Math.min(menu.days.length-1,viewerDayIndex+1);
  else if(viewerMode==='week')viewerWeek=Math.min(menuWeeks().length,viewerWeek+1);
  renderMenuBoard();
});
const visualBoard=document.getElementById('cardapio-board');
visualBoard.addEventListener('touchstart',event=>{swipeStartX=event.changedTouches[0]?.clientX??null;},{passive:true});
visualBoard.addEventListener('touchend',event=>{
  const end=event.changedTouches[0]?.clientX;
  if(swipeStartX===null||end===undefined)return;
  const delta=end-swipeStartX;swipeStartX=null;
  if(Math.abs(delta)<60)return;
  if(delta<0&&viewerMode!=='month')setViewerMode(viewerMode==='day'?'week':'month');
  if(delta>0&&viewerMode!=='day')setViewerMode(viewerMode==='month'?'week':'day');
},{passive:true});
document.getElementById('close-meal-editor').addEventListener('click',()=>document.getElementById('meal-edit-dialog').close());
document.getElementById('meal-edit-dialog').addEventListener('close',()=>{
  document.querySelectorAll('.day.editor-day').forEach(day=>day.classList.remove('editor-day'));
  document.querySelectorAll('.meal-card.editor-meal').forEach(card=>card.classList.remove('editor-meal'));
  renderMenuBoard();
});
document.getElementById('open-menu').addEventListener('click', () => {
  const nextInstitution = document.getElementById('open-institution').value.trim().toLowerCase();
  const nextMonth = document.getElementById('open-month').value;
  if (!/^[a-z0-9][a-z0-9._-]{2,127}$/.test(nextInstitution) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(nextMonth)) {
    setMessage('Informe um ID de instituição e um mês válidos.', true); return;
  }
  location.href = `./cardapio.html?institution=${encodeURIComponent(nextInstitution)}&month=${encodeURIComponent(nextMonth)}`;
});
document.getElementById('check-patients').addEventListener('click',async()=>{
  const status=document.getElementById('patients-status');
  const list=document.getElementById('patients-list');
  status.textContent='Consultando cadastro…';
  list.replaceChildren();
  try {
    await refreshSession();
    const result=await request(`/api/menus/${encodeURIComponent(institutionId)}/patients`);
    if (result.organization!==menu.organization || !Array.isArray(result.patients)) throw new Error('Vínculo institucional incompatível.');
    const registered=new Set(result.patients.map(patient=>patient.login));
    const adapted=new Set([...document.querySelectorAll('.adaptation [data-key="patientLogin"]')].map(input=>input.value.trim()).filter(Boolean));
    const missing=[...registered].filter(login=>!adapted.has(login));
    const absent=[...adapted].filter(login=>!registered.has(login));
    status.textContent=`${registered.size} pacientes na ${menu.organization}. ${missing.length} sem adaptação neste cardápio; ${absent.length} adaptações sem cadastro atual. O cadastro não confirma residência na instituição.`;
    const table=document.createElement('table');
    table.className='patients-table';
    const header=document.createElement('thead');
    const headerRow=document.createElement('tr');
    for (const label of [`Paciente na ${menu.organization}`,'Login','Adaptação neste cardápio']) {
      const cell=document.createElement('th'); cell.textContent=label; headerRow.append(cell);
    }
    header.append(headerRow);
    const body=document.createElement('tbody');
    for (const patient of result.patients) {
      const row=document.createElement('tr');
      for (const value of [patient.name || 'Nome não informado',patient.login || '',adapted.has(patient.login) ? 'Registrada' : 'Pendente']) {
        const cell=document.createElement('td'); cell.textContent=value; row.append(cell);
      }
      body.append(row);
    }
    table.append(header,body);
    list.append(table);
  } catch(error){status.textContent=error.message;}
});
document.getElementById('import-adaptations').addEventListener('change',async event=>{
  const file=event.target.files?.[0];
  if (!file) return;
  try {
    if (file.size > 100_000) throw new Error('O arquivo de adaptações excede o limite de 100 kB.');
    const records=JSON.parse(await file.text());
    if (!Array.isArray(records) || records.length > 100 || records.some(row=>!row || typeof row.patientLogin!=='string' || !/^[a-z0-9][a-z0-9._-]{2,127}$/.test(row.patientLogin))) {
      throw new Error('Arquivo de adaptações inválido.');
    }
    const container=document.getElementById('adaptations');
    container.replaceChildren();
    records.forEach(row=>makeAdaptation({
      ...row, residenceConfirmed:false, dietOrderConfirmed:false, reviewedAt:'',
    }));
    document.getElementById('menu-status').value='draft';
    document.getElementById('nutrient-confirmed').checked=false;
    document.getElementById('allergies-confirmed').checked=false;
    document.getElementById('orders-confirmed').checked=false;
    document.getElementById('roster-confirmed').checked=false;
    document.getElementById('reviewed-at').value='';
    document.getElementById('patients-status').textContent='Adaptações importadas. Confira novamente o cadastro e a residência atual.';
    document.getElementById('patients-list').replaceChildren();
    markDirty();
    setMessage(`${records.length} adaptações importadas para revisão. Salve após conferir as prescrições atuais.`);
  } catch(error){setMessage(error.message,true);} finally{event.target.value='';}
});
workspace.addEventListener('input',markDirty);
workspace.addEventListener('change',markDirty);
workspace.addEventListener('input',event => updateNutrition(event.target));
workspace.addEventListener('change',event => updateNutrition(event.target));
workspace.addEventListener('input',event=>{if(event.target.closest('.meal-card'))renderMenuBoard();});
workspace.addEventListener('change',event=>{if(event.target.closest('.meal-card'))renderMenuBoard();});
window.addEventListener('beforeunload',(event)=>{if(dirty){event.preventDefault();event.returnValue='';}});
for (const [id,scope] of [['print-day','day'],['print-week','week'],['print-month','month']]) {
  document.getElementById(id).addEventListener('click',()=>{
    const view=document.getElementById('menu-view');
    if(scope==='day')view.value=menu.days[viewerMode==='day'?viewerDayIndex:viewerMode==='week'?(viewerWeek-1)*7:0].date;
    else if(scope==='week')view.value=`week-${viewerMode==='week'?viewerWeek:viewerMode==='day'?Math.floor(viewerDayIndex/7)+1:1}`;
    else view.value='month';
    document.getElementById('menu-presentation').value='kitchen';
    preparePrint(collect(),scope);window.print();
  });
}
document.getElementById('show-simple-plan').addEventListener('click',()=>{
  document.getElementById('menu-presentation').value='kitchen';
  applyMenuView();
  document.getElementById('show-simple-plan').setAttribute('aria-pressed','true');
  document.getElementById('show-technical-plan').setAttribute('aria-pressed','false');
});
document.getElementById('show-technical-plan').addEventListener('click',()=>{
  document.getElementById('menu-presentation').value='technical';
  applyMenuView();
  document.getElementById('show-simple-plan').setAttribute('aria-pressed','false');
  document.getElementById('show-technical-plan').setAttribute('aria-pressed','true');
});
document.querySelectorAll('.plan-pdf').forEach(button=>button.addEventListener('click',()=>{
  if(!menu)return;
  const scope=viewerMode==='day'?'day':viewerMode==='week'?'week':'month';
  const view=document.getElementById('menu-view');
  if(scope==='day')view.value=menu.days[viewerMode==='day'?viewerDayIndex:viewerMode==='week'?(viewerWeek-1)*7:0].date;
  else if(scope==='week')view.value=`week-${viewerMode==='week'?viewerWeek:viewerMode==='day'?Math.floor(viewerDayIndex/7)+1:1}`;
  else view.value='month';
  document.getElementById('menu-presentation').value=button.dataset.presentation;
  applyMenuView();
  preparePrint(collect(),scope);
  window.print();
}));
document.getElementById('save-menu').addEventListener('click',async()=>{
  const button=document.getElementById('save-menu');
  const submitted=collect();
  button.disabled=true;
  workspace.inert=true;
  setMessage('Salvando cardápio…');
  try {
    await refreshSession();
    const payload=await request(endpoint,{method:'PUT',headers:{'X-OCTN-CSRF':csrfToken},body:JSON.stringify({menu:submitted,revision})});
    menu=payload.menu;
    revision=menu.revision || '';
    dirty=false;
    syncSavedNutrition();
    document.getElementById('save-state').textContent='Salvo no sistema';
    setMessage('Cardápio salvo no sistema.');
    await loadOperations();
  } catch(error){setMessage(error.message,true);} finally{workspace.inert=false;button.disabled=false;}
});

async function start() {
  try {
    if (!/^[a-z0-9][a-z0-9._-]{2,127}$/.test(institutionId) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Instituição ou mês inválido.');
    document.getElementById('open-institution').value = institutionId;
    document.getElementById('open-month').value = month;
    await refreshSession();
    const saved=await request(endpoint);
    if (!saved.menu) throw new Error('Minuta inicial indisponível.');
    menu=saved.menu;
    revision=menu.revision || '';
    setMessage(saved.source === 'seed'
      ? 'Minuta inicial carregada. Selecione os alimentos e gramaturas na base da organização antes da revisão.'
      : saved.source === 'legacy_needs_nutrition'
        ? 'O registro anterior não contém alimentos e gramaturas vinculados. Ele foi aberto como minuta; complete a composição técnica e salve.'
        : saved.source === 'legacy_needs_census'
          ? 'O registro anterior não contém censo por refeição. Ele foi aberto como minuta; confira residentes e funcionários antes de salvar.'
        : 'Cardápio carregado do sistema.');
    fillForm();
    const connection = await connectionStatus();
    if (connection.connected) await loadFoods();
    else document.getElementById('catalog-status').textContent = 'Conecte ao TratamentoWeb para acessar os alimentos.';
    await loadOperations();
  } catch(error){setMessage(error.message,true);}
}
start();


