const apiUrl = document.querySelector('meta[name="octn-api-url"]')?.content?.trim().replace(/\/$/, '') || '';
const endpoint = '/api/menus/geronvida/2027-01';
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
  return String(value || '').replace(/[&<>"']/g, item => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[item]));
}

function foodDisplay(food) { return food.nome; }
function formatNumber(value) { return value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 }); }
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
      editor.querySelector('.meal-nutrients').textContent = `Total da refeição: ${formatNutrients(sumRows(mainRows))}`;
    });
    const complete = [...card.querySelectorAll('.meal-editor')].every(editor => editor.querySelector('.main-items .food-row'));
    card.querySelector('.day-nutrients').textContent = `Total do dia: ${formatNutrients(complete ? sumRows(dailyRows) : null)}`;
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
  input.placeholder = 'Selecione na base da ORG_0002';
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
  remove.addEventListener('click', () => { row.remove(); markDirty(); updateNutrition(); });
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
    const result = await request('/api/menus/geronvida/foods');
    if (result.organization !== 'ORG_0002' || !Array.isArray(result.foods)) throw new Error('Base de alimentos incompatível.');
    foodCatalog = new Map(result.foods.map(food => [food.id, food]));
    status.textContent = `${result.foods.length} alimentos da ORG_0002 disponíveis. Valores por 100 g; confira fonte, preparo e gramatura.`;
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
  } catch (error) {
    status.textContent = `Base nutricional indisponível: ${error.message} A composição técnica requer a integração ativa com o TratamentoWeb.`;
  }
}

function renderFoodResults() {
  const query = document.getElementById('food-search').value.trim().toLocaleLowerCase('pt-BR');
  const matches = [...foodCatalog.values()].filter(food => `${food.nome} ${food.categoria} ${food.codigoTaco || ''}`.toLocaleLowerCase('pt-BR').includes(query));
  document.getElementById('food-picker-count').textContent = `${matches.length} resultado(s); exibindo até 60.`;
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
      markDirty(); updateNutrition();
    });
    results.append(button);
  });
}

function openFoodPicker(row) {
  if (!foodCatalog.size) { setMessage('A base de alimentos da ORG_0002 está indisponível. Tente recarregar a página.', true); return; }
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
}

function fillForm() {
  document.getElementById('institution-name').value = menu.institutionName || 'Geronvida';
  document.getElementById('menu-status').value = menu.status || 'draft';
  document.getElementById('substitutions').value = menu.substitutions || '';
  document.getElementById('operational-notes').value = menu.operationalNotes || '';
  document.getElementById('nutritionist').value = menu.review?.nutritionist || '';
  document.getElementById('crn').value = menu.review?.crn || '';
  document.getElementById('reviewed-at').value = (menu.review?.reviewedAt || '').slice(0,10);
  document.getElementById('nutrient-confirmed').checked = menu.review?.nutrientAnalysisConfirmed === true;
  document.getElementById('allergies-confirmed').checked = menu.review?.allergiesConfirmed === true;
  document.getElementById('orders-confirmed').checked = menu.review?.dietOrdersConfirmed === true;
  document.getElementById('roster-confirmed').checked = menu.review?.rosterConfirmed === true;
  const weeks = document.getElementById('weeks');
  weeks.replaceChildren();
  for (let start = 0; start < menu.days.length; start += 7) {
    const group = menu.days.slice(start,start+7);
    const details = document.createElement('details');
    details.className = 'week';
    if (start === 0) details.open = true;
    const summary = document.createElement('summary');
    summary.textContent = `Semana ${Math.floor(start/7)+1} · ${group[0].date.slice(8)}/01 a ${group.at(-1).date.slice(8)}/01`;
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
        const title = document.createElement('h4');
        title.textContent = mealLabels[index];
        const label = document.createElement('label');
        label.textContent = 'Observações do preparo (texto auxiliar)';
        const textarea = document.createElement('textarea');
        textarea.dataset.meal = key;
        textarea.maxLength = 500;
        textarea.value = day[key] || '';
        label.append(textarea);
        mealCard.append(title, technicalEditor(key, day.technical?.[key]), label);
        meals.append(mealCard);
      });
      card.append(meals);
      const dayNutrients = document.createElement('p');
      dayNutrients.className = 'day-nutrients';
      card.append(dayNutrients);
      content.append(card);
    }
    details.append(content);
    weeks.append(details);
  }
  document.getElementById('adaptations').replaceChildren();
  (menu.patientAdaptations || []).forEach(makeAdaptation);
  document.getElementById('day-count').textContent = String(menu.days.length);
  document.getElementById('meal-count').textContent = String(menu.days.length * 6);
  document.getElementById('save-state').textContent = revision ? 'Salvo no sistema' : 'Minuta inicial';
  updateNutrition();
  dirty = false;
  workspace.hidden = false;
  document.getElementById('save-menu').disabled = false;
  document.getElementById('print-menu').disabled = false;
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
  ]));
  const patientAdaptations = [...document.querySelectorAll('.adaptation')].map(row => Object.fromEntries(
    ['patientLogin','specialDiet','texture','risks','substitutions','reviewedAt'].map(key => [key,row.querySelector(`[data-key="${key}"]`).value.trim()])
      .concat(['residenceConfirmed','dietOrderConfirmed'].map(key => [key,row.querySelector(`[data-key="${key}"]`).checked]))
  )).filter(row => row.patientLogin);
  return {
    institutionId:'geronvida', institutionName:document.getElementById('institution-name').value.trim(), organization:'ORG_0002', month:'2027-01',
    status:document.getElementById('menu-status').value, days,
    substitutions:document.getElementById('substitutions').value.trim(), operationalNotes:document.getElementById('operational-notes').value.trim(),
    patientAdaptations,
    review:{nutritionist:document.getElementById('nutritionist').value.trim(),crn:document.getElementById('crn').value.trim(),reviewedAt:document.getElementById('reviewed-at').value,nutrientAnalysisConfirmed:document.getElementById('nutrient-confirmed').checked,allergiesConfirmed:document.getElementById('allergies-confirmed').checked,dietOrdersConfirmed:document.getElementById('orders-confirmed').checked,rosterConfirmed:document.getElementById('roster-confirmed').checked},
  };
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
}

function printMealCell(date, key, description) {
  const card = [...document.querySelectorAll('.day')].find(day => day.dataset.date === date);
  const editor = card?.querySelector(`[data-technical="${key}"]`);
  const items = [...(editor?.querySelectorAll('.main-items .food-row') || [])];
  const alternatives = [...(editor?.querySelectorAll('.alternative-items .food-row') || [])];
  const line = row => `<div class="print-food"><strong>${esc(row.querySelector('[data-food-name]').value || 'Alimento pendente')} · ${esc(row.querySelector('[data-grams]').value || '—')} g</strong><br>${esc(formatNutrients(rowNutrients(row)))}<br><small>${esc(row.querySelector('.food-row-meta')?.textContent || '')}</small></div>`;
  const main = items.length ? items.map(line).join('') : '<em>Composição técnica pendente</em>';
  const alternates = alternatives.length ? `<div class="print-alternatives"><strong>Substituições previstas</strong>${alternatives.map(row => `<p>Para ${esc(row.querySelector('[data-replaces]').selectedOptions[0]?.textContent || 'alimento pendente')}: ${line(row)}</p>`).join('')}</div>` : '';
  return `${esc(description)}<div class="print-technical">${main}${alternates}<strong>Total: ${esc(formatNutrients(sumRows(items)))}</strong></div>`;
}

function preparePrint(current) {
  const printView = document.getElementById('print-view');
  printView.innerHTML = '';
  for (let start=0; start<current.days.length; start+=7) {
    const group=current.days.slice(start,start+7);
    const heading=document.createElement('h2');
    heading.textContent=`Semana ${Math.floor(start/7)+1} · ${group[0].date.slice(8)}/01 a ${group.at(-1).date.slice(8)}/01`;
    printView.append(heading);
    const table=document.createElement('table');
    table.innerHTML=`<thead><tr><th>Dia</th>${mealLabels.map(label=>`<th>${esc(label)}</th>`).join('')}</tr></thead><tbody>${group.map(day=>`<tr><td>${esc(day.date.slice(8))}/01<br><small>${esc([...document.querySelectorAll('.day')].find(card=>card.dataset.date===day.date)?.querySelector('.day-nutrients')?.textContent || '')}</small></td>${mealKeys.map(key=>`<td>${printMealCell(day.date,key,day[key])}</td>`).join('')}</tr>`).join('')}</tbody>`;
    printView.append(table);
    const note=document.createElement('p');
    note.className='print-note';
    const statusLabel = {draft:'Minuta',ready_for_review:'Aguardando revisão',approved:'Revisão clínica registrada'}[current.status] || current.status;
    note.textContent=`Status: ${statusLabel}. Nutricionista: ${current.review.nutritionist || 'pendente'} · CRN: ${current.review.crn || 'pendente'}. Consistência e porções seguem prescrição individual.`;
    printView.append(note);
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
document.getElementById('check-patients').addEventListener('click',async()=>{
  const status=document.getElementById('patients-status');
  const list=document.getElementById('patients-list');
  status.textContent='Consultando cadastro…';
  list.replaceChildren();
  try {
    await refreshSession();
    const result=await request('/api/menus/geronvida/patients');
    if (result.organization!=='ORG_0002' || !Array.isArray(result.patients)) throw new Error('Vínculo institucional incompatível com a ORG_0002.');
    const registered=new Set(result.patients.map(patient=>patient.login));
    const adapted=new Set([...document.querySelectorAll('.adaptation [data-key="patientLogin"]')].map(input=>input.value.trim()).filter(Boolean));
    const missing=[...registered].filter(login=>!adapted.has(login));
    const absent=[...adapted].filter(login=>!registered.has(login));
    status.textContent=`${registered.size} pacientes na ORG_0002. ${missing.length} sem adaptação neste cardápio; ${absent.length} adaptações sem cadastro atual. O cadastro não confirma residência na Geronvida.`;
    const table=document.createElement('table');
    table.className='patients-table';
    const header=document.createElement('thead');
    const headerRow=document.createElement('tr');
    for (const label of ['Paciente na ORG_0002','Login','Adaptação neste cardápio']) {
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
window.addEventListener('beforeunload',(event)=>{if(dirty){event.preventDefault();event.returnValue='';}});
document.getElementById('print-menu').addEventListener('click',()=>{preparePrint(collect());window.print();});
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
  } catch(error){setMessage(error.message,true);} finally{workspace.inert=false;button.disabled=false;}
});

async function start() {
  try {
    await refreshSession();
    const saved=await request(endpoint);
    if (!saved.menu) throw new Error('Minuta inicial indisponível.');
    menu=saved.menu;
    revision=menu.revision || '';
    setMessage(saved.source === 'seed'
      ? 'Minuta inicial carregada. Selecione os alimentos e gramaturas na base da ORG_0002 antes da revisão.'
      : saved.source === 'legacy_needs_nutrition'
        ? 'O registro anterior não contém alimentos e gramaturas vinculados. Ele foi aberto como minuta; complete a composição técnica e salve.'
        : 'Cardápio carregado do sistema.');
    fillForm();
    await loadFoods();
  } catch(error){setMessage(error.message,true);}
}
start();
