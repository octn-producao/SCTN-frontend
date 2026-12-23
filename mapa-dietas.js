const apiUrl = document.querySelector('meta[name="octn-api-url"]')?.content?.trim().replace(/\/$/, '') || '';
const params = new URLSearchParams(location.search);
const institutionId = params.get('institution') || 'geronvida';
const month = params.get('month') || '2027-01';
const endpoint = `/api/menus/${encodeURIComponent(institutionId)}/${encodeURIComponent(month)}`;
const mealKeys = ['breakfast','morning','lunch','afternoon','dinner','supper'];
const mealLabels = ['Café da manhã','Lanche da manhã','Almoço','Lanche da tarde','Jantar','Ceia'];
const nutrients = [['kcal','kcal'],['carboidratos','Carb. g'],['proteinas','Prot. g'],['gorduras','Lip. g'],['gordurasSaturadas','Sat. g'],['gordurasTrans','Trans g'],['fibras','Fibra g'],['sodio','Sódio mg']];
let csrfToken = '', sessionLogin = '', revision = '', dirty = false;
let map = null, menu = null, roster = [], selectedLogin = '';
let treatmentWebPreview = null;

function message(value, error = false) {
  const element = document.getElementById('map-message');
  element.textContent = value;
  element.style.color = error ? '#a13025' : '#15566a';
}
async function request(path, options = {}) {
  if (!apiUrl) throw new Error('API do SCTN não configurada.');
  const response = await fetch(`${apiUrl}${path}`, { method: options.method || 'GET', credentials: 'include', cache: 'no-store',
    headers: { Accept: 'application/json', ...(options.body ? {'Content-Type':'application/json'} : {}), ...(options.headers || {}) }, body: options.body });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Falha ao comunicar com o servidor.');
  return data;
}
async function refreshSession() {
  const session = await request('/api/auth/session');
  if (!session.authenticated || session.user?.cargo !== 'nutricionista') throw new Error('Entre com uma conta de nutricionista na área profissional.');
  if (sessionLogin && sessionLogin !== session.user.username) throw new Error('A sessão profissional mudou. Entre novamente.');
  sessionLogin = session.user.username;
  csrfToken = session.csrfToken || '';
}
function formatNumber(value) { return value === null || value === undefined ? '—' : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: 1 }); }
function formatNutrients(value) { return value ? nutrients.map(([key,label]) => `${label}: ${formatNumber(value[key])}`).join(' · ') : 'Composição técnica pendente'; }
function sumValues(values) {
  if (!values.length) return null;
  return Object.fromEntries(nutrients.map(([key]) => [key, values.every(value => value && value[key] !== null && value[key] !== undefined)
    ? Math.round((values.reduce((sum, value) => sum + value[key], 0) + Number.EPSILON) * 100) / 100 : null]));
}
function currentResident() { return map?.residents.find(row => row.patientLogin === selectedLogin) || null; }
function selectedDate() { return document.getElementById('menu-date').value; }
function clearTreatmentWebPreview() {
  treatmentWebPreview = null;
  document.getElementById('publish-treatmentweb').disabled = true;
  document.getElementById('treatmentweb-plan-preview').replaceChildren();
}
function markDirty() {
  clearTreatmentWebPreview();
  if (map?.status === 'approved') {
    map.status = 'draft';
    document.getElementById('map-status').value = 'draft';
    document.getElementById('map-reviewed-at').value = '';
    map.review.reviewedAt = '';
    const resident = currentResident();
    if (resident) { resident.dietOrderConfirmed = false; resident.allergiesConfirmed = false; resident.swallowingConfirmed = false; resident.reviewedAt = ''; renderResident(); }
    message('A revisão foi retirada após a alteração. Confira novamente antes de aprovar.');
  }
  dirty = true;
  document.getElementById('map-save-state').textContent = 'Alterações não salvas';
}
function residentOption(row) { const option = document.createElement('option'); option.value = row.patientLogin; option.textContent = row.patientName; return option; }
function renderResidentList() {
  const select = document.getElementById('resident-select');
  select.replaceChildren(new Option('Selecione um paciente', ''), ...map.residents.map(residentOption));
  if (selectedLogin && !map.residents.some(row => row.patientLogin === selectedLogin)) selectedLogin = '';
  select.value = selectedLogin;
  document.getElementById('roster-status').textContent = `${map.residents.length} pacientes no mapa. O cadastro da ${menu.organization} não confirma residência na instituição.`;
  renderResident();
}
function renderResident() {
  const row = currentResident();
  const workspace = document.getElementById('resident-workspace');
  workspace.hidden = !row;
  if (!row) return;
  document.getElementById('resident-title').textContent = `${row.patientName} · ${(row.dietType || (row.specialDiet ? 'special' : 'common')) === 'special' ? 'dieta especial' : 'dieta comum'}`;
  document.querySelectorAll('[data-resident]').forEach(input => {
    const key = input.dataset.resident;
    if (input.type === 'checkbox') input.checked = row[key] === true;
    else input.value = key === 'dietType' ? (row.dietType || (row.specialDiet ? 'special' : 'common')) : row[key] || '';
  });
  renderPatientDay();
}
function getAdjustment(row, date, meal, foodId) {
  return row.adjustments.find(item => item.date === date && item.meal === meal && item.replacesFoodId === foodId);
}
function selectedFood(row, date, mealKey, item, alternatives) {
  const adjustment = getAdjustment(row, date, mealKey, item.foodId);
  return alternatives.find(alt => alt.foodId === adjustment?.foodId && alt.grams === adjustment?.grams) || item;
}
function dayOfferings(row, day, interactive = false) {
  const grid = document.createElement('div'); grid.className = 'meals';
  const selectedNutrients = [];
  let complete = true;
  mealKeys.forEach((key, index) => {
    const card = document.createElement('section'); card.className = 'meal-card patient-meal';
    const heading = document.createElement('h4'); heading.textContent = mealLabels[index]; card.append(heading);
    const description = document.createElement('p'); description.className = 'meal-description'; description.textContent = day[key] || ''; card.append(description);
    const technical = day.technical?.[key];
    if (!technical?.items?.length) {
      complete = false;
      const pending = document.createElement('p'); pending.className = 'meal-description'; pending.textContent = 'Alimentos e gramaturas pendentes no cardápio técnico.'; card.append(pending);
    } else technical.items.forEach(item => {
      const alternatives = (technical.alternatives || []).filter(alt => alt.replacesFoodId === item.foodId);
      const chosen = selectedFood(row, day.date, key, item, alternatives);
      selectedNutrients.push(chosen.nutrients || null);
      const food = document.createElement('div'); food.className = 'patient-food';
      const title = document.createElement('strong'); title.textContent = `${chosen.foodName || chosen.foodId} · ${formatNumber(chosen.grams)} g`;
      const detail = document.createElement('small'); detail.textContent = formatNutrients(chosen.nutrients);
      food.append(title, detail);
      if (interactive && alternatives.length) {
        const label = document.createElement('label'); label.textContent = `Opção para ${item.foodName || item.foodId}`;
        const select = document.createElement('select');
        select.add(new Option(`${item.foodName || item.foodId} · ${formatNumber(item.grams)} g (padrão)`, ''));
        alternatives.forEach((alt, altIndex) => select.add(new Option(`${alt.foodName || alt.foodId} · ${formatNumber(alt.grams)} g`, String(altIndex))));
        const selectedIndex = alternatives.findIndex(alt => alt.foodId === chosen.foodId && alt.grams === chosen.grams);
        select.value = chosen === item ? '' : String(selectedIndex);
        select.addEventListener('change', () => {
          row.adjustments = row.adjustments.filter(adjustment => !(adjustment.date === day.date && adjustment.meal === key && adjustment.replacesFoodId === item.foodId));
          if (select.value !== '') {
            const alt = alternatives[Number(select.value)];
            row.adjustments.push({ date: day.date, meal: key, replacesFoodId: item.foodId, foodId: alt.foodId, grams: alt.grams, note: '' });
          }
          markDirty(); renderPatientDay();
        });
        label.append(select); food.append(label);
      }
      card.append(food);
    });
    grid.append(card);
  });
  return { grid, total: complete ? sumValues(selectedNutrients) : null };
}
function renderPatientDay() {
  const row = currentResident();
  if (!row || !menu) return;
  const selection = selectedDate();
  const days = selection === 'month' ? menu.days : selection.startsWith('week-')
    ? menu.days.slice((Number(selection.slice(5)) - 1) * 7, Number(selection.slice(5)) * 7)
    : menu.days.filter(day => day.date === selection);
  const container = document.getElementById('patient-day'); container.replaceChildren();
  const totals = [];
  for (const day of days) {
    const heading = document.createElement('h3');
    heading.textContent = new Intl.DateTimeFormat('pt-BR',{weekday:'long',day:'2-digit',month:'long',timeZone:'UTC'}).format(new Date(`${day.date}T12:00:00Z`));
    const result = dayOfferings(row, day, true);
    const total = document.createElement('p'); total.className = 'day-nutrients';
    total.textContent = `Total do dia: ${formatNutrients(result.total)}`;
    container.append(heading, result.grid, total);
    totals.push(result.total);
  }
  document.getElementById('patient-day-total').textContent = `Total do período para ${row.patientName}: ${formatNutrients(totals.every(Boolean) ? sumValues(totals) : null)}. Conferir também prescrição, consistência, alergias e ingestão real.`;
}
function fillPage() {
  document.getElementById('map-status').value = map.status || 'draft';
  document.getElementById('map-nutritionist').value = map.review?.nutritionist || '';
  document.getElementById('map-crn').value = map.review?.crn || '';
  document.getElementById('map-reviewed-at').value = map.review?.reviewedAt || '';
  document.getElementById('map-save-state').textContent = revision ? 'Salvo no sistema' : 'Minuta inicial';
  const rosterSelect = document.getElementById('roster-select');
  rosterSelect.replaceChildren(new Option('Selecione pelo nome', ''), ...roster.map(patient => new Option(patient.name, patient.login)));
  const dateSelect = document.getElementById('menu-date');
  dateSelect.replaceChildren(new Option('Mês inteiro', 'month'));
  for (let start = 0; start < menu.days.length; start += 7) {
    const group = menu.days.slice(start, start + 7);
    dateSelect.add(new Option(`Semana ${Math.floor(start / 7) + 1} · ${group[0].date.slice(8)} a ${group.at(-1).date.slice(8)}`, `week-${Math.floor(start / 7) + 1}`));
  }
  menu.days.forEach(day => dateSelect.add(new Option(new Intl.DateTimeFormat('pt-BR',{weekday:'long',day:'2-digit',month:'long',timeZone:'UTC'}).format(new Date(`${day.date}T12:00:00Z`)), day.date)));
  dateSelect.value = menu.days[0].date;
  renderResidentList();
  document.getElementById('map-workspace').hidden = false;
  document.getElementById('save-map').disabled = false;
  document.getElementById('print-map').disabled = false;
  document.getElementById('print-kitchen-map').disabled = false;
}
document.getElementById('resident-select').addEventListener('change', event => { selectedLogin = event.target.value; renderResident(); });
document.getElementById('menu-date').addEventListener('change', () => { clearTreatmentWebPreview(); renderPatientDay(); });
document.getElementById('preview-treatmentweb').addEventListener('click', async () => {
  const button = document.getElementById('preview-treatmentweb');
  const status = document.getElementById('treatmentweb-plan-status');
  button.disabled = true; clearTreatmentWebPreview(); status.textContent = 'Conferindo cardápio, mapa, censo e base de alimentos…';
  try {
    if (dirty) throw new Error('Salve o mapa antes de conferir os planos.');
    await refreshSession();
    const period = selectedDate();
    const summary = await request(`${endpoint}/treatmentweb/preview?period=${encodeURIComponent(period)}`);
    const container = document.getElementById('treatmentweb-plan-preview');
    const heading = document.createElement('p');
    heading.textContent = `${summary.total} planos novos para ${summary.patients.length} residentes em ${summary.dates.length} dia(s) da ${summary.organization}.`;
    container.append(heading);
    const dates = document.createElement('p');
    dates.textContent = summary.dates.map(row => `${row.date}: ${row.count}`).join(' · ');
    container.append(dates);
    const names = document.createElement('p');
    names.textContent = `Pacientes: ${summary.patients.map(row => row.name).join(', ')}.`;
    container.append(names);
    if (/^\d{4}-\d{2}-\d{2}$/.test(period)) {
      const detail = await request(`${endpoint}/treatmentweb/preview/${encodeURIComponent(period)}`);
      for (const plan of detail.plans) {
        const panel = document.createElement('details');
        const title = document.createElement('summary'); title.textContent = `${plan.patientName} · ${plan.documentId}`; panel.append(title);
        for (const [key,label] of [['breakfast','Café da manhã'],['morningSnack','Lanche da manhã'],['lunch','Almoço'],['afternoonSnack','Lanche da tarde'],['dinner','Jantar'],['supper','Ceia']]) {
          const text = document.createElement('p'); text.textContent = `${label}: ${plan.data[key].replaceAll('\n', '; ')}. ${plan.data.observacoes_refeicoes[key] || ''}`; panel.append(text);
        }
        container.append(panel);
      }
    }
    treatmentWebPreview = summary;
    document.getElementById('publish-treatmentweb').disabled = false;
    status.textContent = 'Prévia pronta. Confira os pacientes e os planos antes de criar.';
  } catch(error) { status.textContent = error.message; }
  finally { button.disabled = false; }
});
document.getElementById('publish-treatmentweb').addEventListener('click', async () => {
  const preview = treatmentWebPreview;
  const status = document.getElementById('treatmentweb-plan-status');
  if (!preview || dirty) return;
  const button = document.getElementById('publish-treatmentweb'); button.disabled = true;
  let created = 0;
  try {
    await refreshSession();
    for (const [index, day] of preview.dates.entries()) {
      status.textContent = `Criando planos do dia ${day.date} (${index + 1}/${preview.dates.length})…`;
      const result = await request(`${endpoint}/treatmentweb/publish/${encodeURIComponent(day.date)}`, {
        method:'POST', headers:{'X-OCTN-CSRF':csrfToken},
        body:JSON.stringify({ menuRevision:preview.menuRevision, mapRevision:preview.mapRevision }),
      });
      created += result.created;
    }
    status.textContent = `${created} planos criados no TratamentoWeb. Os planos anteriores foram preservados.`;
    clearTreatmentWebPreview();
  } catch(error) { status.textContent = `${created} planos criados até a interrupção. ${error.message}`; clearTreatmentWebPreview(); }
});
document.getElementById('add-resident').addEventListener('click', () => {
  const login = document.getElementById('roster-select').value;
  const patient = roster.find(item => item.login === login);
  if (!patient) return message('Selecione um paciente cadastrado.', true);
  if (map.residents.some(row => row.patientLogin === login)) { selectedLogin = login; renderResidentList(); return; }
  map.residents.push({ patientLogin: login, patientName: patient.name, bedNumber:'', dietType:'common', comorbidities:'', specialDiet:'', texture:'', liquidsTexture:'', allergies:'', risks:'', substitutions:'', hydration:'', reviewedAt:'', residenceConfirmed:false, dietOrderConfirmed:false, allergiesConfirmed:false, swallowingConfirmed:false, adjustments:[] });
  map.residents.sort((a,b) => a.patientName.localeCompare(b.patientName,'pt-BR'));
  selectedLogin = login; markDirty(); renderResidentList();
});
document.getElementById('import-clinical').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    if (file.size > 100_000) throw new Error('Arquivo clínico excede 100 kB.');
    const records = JSON.parse(await file.text());
    if (!Array.isArray(records) || records.length > 100 || records.some(record => !record || typeof record.patientLogin !== 'string')) throw new Error('Arquivo clínico inválido.');
    const names = new Map(roster.map(patient => [patient.login, patient.name]));
    let included = 0;
    for (const old of records) {
      if (!names.has(old.patientLogin)) continue;
      let row = map.residents.find(resident => resident.patientLogin === old.patientLogin);
      if (!row) {
        row = { patientLogin:old.patientLogin, patientName:names.get(old.patientLogin), bedNumber:'', dietType:old.dietType || (old.specialDiet ? 'special' : 'common'), comorbidities:'', specialDiet:'', texture:'', liquidsTexture:'', allergies:'', risks:'', substitutions:'', hydration:'', reviewedAt:'', residenceConfirmed:false, dietOrderConfirmed:false, allergiesConfirmed:false, swallowingConfirmed:false, adjustments:[] };
        map.residents.push(row);
      }
      for (const key of ['specialDiet','texture','risks','substitutions']) if (!row[key] && typeof old[key] === 'string') row[key] = old[key].slice(0, key === 'substitutions' ? 1000 : key === 'risks' ? 600 : key === 'specialDiet' ? 500 : 120);
      row.residenceConfirmed = false;
      row.dietOrderConfirmed = false;
      row.allergiesConfirmed = false;
      row.swallowingConfirmed = false;
      row.reviewedAt = '';
      included += 1;
    }
    map.residents.sort((a,b) => a.patientName.localeCompare(b.patientName,'pt-BR'));
    markDirty(); renderResidentList();
    message(`${included} registros históricos associados ao cadastro atual. Confira residência, prontuário e prescrição antes de salvar ou usar.`);
  } catch (error) { message(error.message, true); }
  finally { event.target.value = ''; }
});
document.getElementById('remove-resident').addEventListener('click', () => {
  if (!selectedLogin) return;
  map.residents = map.residents.filter(row => row.patientLogin !== selectedLogin);
  selectedLogin = ''; markDirty(); renderResidentList();
});
document.querySelectorAll('[data-resident]').forEach(input => {
  input.addEventListener(input.type === 'checkbox' ? 'change' : 'input', () => {
    const row = currentResident(); if (!row) return;
    row[input.dataset.resident] = input.type === 'checkbox' ? input.checked : input.value;
    if (input.dataset.resident === 'dietType') document.getElementById('resident-title').textContent = `${row.patientName} · ${row.dietType === 'special' ? 'dieta especial' : 'dieta comum'}`;
    markDirty();
  });
});
for (const [id,key] of [['map-status','status'],['map-nutritionist','nutritionist'],['map-crn','crn'],['map-reviewed-at','reviewedAt']]) {
  document.getElementById(id).addEventListener(id === 'map-status' ? 'change' : 'input', event => {
    if (key === 'status') map.status = event.target.value;
    else map.review[key] = event.target.value;
    if (key !== 'status') markDirty(); else { dirty = true; document.getElementById('map-save-state').textContent = 'Alterações não salvas'; }
  });
}
document.getElementById('save-map').addEventListener('click', async () => {
  const button = document.getElementById('save-map'); button.disabled = true;
  message('Salvando mapa de dietas…');
  try {
    await refreshSession();
    const result = await request(`${endpoint}/diet-map`, { method:'PUT', headers:{'X-OCTN-CSRF':csrfToken}, body:JSON.stringify({ map, revision }) });
    map = result.map; revision = map.revision || ''; dirty = false;
    document.getElementById('map-save-state').textContent = 'Salvo no sistema';
    message('Mapa de dietas salvo no sistema.'); renderResidentList();
  } catch (error) { message(error.message, true); } finally { button.disabled = false; }
});
document.getElementById('print-map').addEventListener('click', () => {
  const row = currentResident();
  if (!row) return message('Selecione um paciente para imprimir.', true);
  const view = document.getElementById('print-view'); view.replaceChildren();
  const title = document.createElement('h1'); title.textContent = `Mapa de dietas · ${row.patientName}`;
  const details = document.createElement('p'); details.className = 'print-note';
  const isSpecialDiet = (row.dietType || (row.specialDiet ? 'special' : 'common')) === 'special';
  details.textContent = `${menu.institutionName} · ${month} · ${map.status === 'approved' ? 'Revisão da consultoria registrada' : 'Minuta'} · Nutricionista consultora/elaboradora: ${map.review.nutritionist || 'pendente'} · CRN: ${map.review.crn || 'pendente'}. Leito: ${row.bedNumber || 'pendente'}. Tipo: ${isSpecialDiet ? 'DIETA ESPECIAL' : 'DIETA COMUM'}. Prescrição/dieta: ${isSpecialDiet ? row.specialDiet || 'não informada' : 'não se aplica'}. Consistência: ${row.texture || 'pendente'}. Líquidos: ${row.liquidsTexture || 'pendente'}. Alergias: ${row.allergies || 'pendente'}.`;
  const legalBasis = document.createElement('p'); legalBasis.className = 'print-note';
  legalBasis.textContent = 'CONSULTORIA NUTRICIONAL: este documento é produto de consultoria; não designa a profissional como RT da ILPI/UAN nem equivale à anotação de RT/ARAAN no CRN. A consultora responde pelo serviço prestado no escopo contratado. CLASSIFICAÇÃO: folha individual de apoio, de acesso restrito; manter a prescrição e a evolução no prontuário. Referências: RDC Anvisa nº 502/2021, arts. 6º, II, 13 e 33; Resolução CFN nº 600/2018, Anexo II, Nutrição Clínica em ILPI; Lei Municipal de Salvador nº 9.525/2020, art. 66, XI; Lei BA nº 14.878/2025, art. 210, XI; LGPD (Lei nº 13.709/2018), arts. 5º, II, e 11.';
  view.append(title, details, legalBasis);
  const selection = selectedDate();
  const days = selection === 'month' ? menu.days : selection.startsWith('week-')
    ? menu.days.slice((Number(selection.slice(5)) - 1) * 7, Number(selection.slice(5)) * 7)
    : menu.days.filter(day => day.date === selection);
  days.forEach(day => {
    const heading = document.createElement('h2'); heading.textContent = new Intl.DateTimeFormat('pt-BR',{weekday:'long',day:'2-digit',month:'long',timeZone:'UTC'}).format(new Date(`${day.date}T12:00:00Z`));
    const result = dayOfferings(row, day);
    const total = document.createElement('p'); total.className = 'print-note'; total.textContent = `Total: ${formatNutrients(result.total)}`;
    view.append(heading, result.grid, total);
  });
  window.print();
});
document.getElementById('print-kitchen-map').addEventListener('click', () => {
  if (!map?.residents?.length) return message('Adicione residentes e confira as dietas antes de imprimir o mapa.', true);
  const view = document.getElementById('print-view'); view.replaceChildren();
  const title = document.createElement('h1'); title.textContent = `Mapa de dietas da cozinha · ${menu.institutionName}`;
  const status = document.createElement('p'); status.className = 'print-note';
  status.textContent = `${menu.organization} · Cardápio ${month} · ${map.status === 'approved' ? 'REVISÃO DA CONSULTORIA REGISTRADA' : 'MINUTA — NÃO USAR COMO ORIENTAÇÃO DE PRODUÇÃO'} · Nutricionista consultora/elaboradora: ${map.review?.nutritionist || 'pendente'} · CRN: ${map.review?.crn || 'pendente'} · Revisão: ${map.review?.reviewedAt || 'pendente'}`;
  const notice = document.createElement('p'); notice.className = 'print-note';
  notice.textContent = 'Uso restrito da equipe autorizada. Confira a prescrição vigente e o prontuário antes do preparo e da oferta. Diagnóstico isolado não define dieta.';
  const legalBasis = document.createElement('p'); legalBasis.className = 'print-note';
  legalBasis.textContent = 'CONSULTORIA NUTRICIONAL: este mapa é produto de consultoria; não designa a profissional como RT da ILPI/UAN nem equivale à anotação de RT/ARAAN no CRN. A consultora responde pelo serviço prestado no escopo contratado. CLASSIFICAÇÃO: registro operacional para apoiar a prescrição individual e a supervisão da oferta; este formato de mapa não é formulário imposto pela norma. Acesso restrito: contém dados de saúde. Referências: RDC Anvisa nº 502/2021, arts. 6º, II, 13, 33 e 45; Resolução CFN nº 600/2018, Anexo II, Nutrição Clínica em ILPI; Lei Municipal de Salvador nº 9.525/2020, art. 66, XI; Lei BA nº 14.878/2025, arts. 124–140 e 210, XI; LGPD (Lei nº 13.709/2018), arts. 5º, II, e 11.';
  const table = document.createElement('table'); table.className = 'kitchen-diet-map';
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  ['Residente / quarto / leito', 'Tipo de dieta (comum/especial) e prescrição', 'Consistência dos alimentos', 'Consistência dos líquidos', 'Alergias / intolerâncias', 'Cuidados, substituições e hidratação', 'Conferência'].forEach(label => {
    const cell = document.createElement('th'); cell.textContent = label; headRow.append(cell);
  });
  head.append(headRow); table.append(head);
  const body = document.createElement('tbody');
  [...map.residents].sort((a,b) => a.patientName.localeCompare(b.patientName, 'pt-BR')).forEach(row => {
    const tr = document.createElement('tr');
    const review = [
      row.residenceConfirmed ? 'Residência confirmada' : 'RESIDÊNCIA PENDENTE',
      row.dietOrderConfirmed ? 'Prescrição conferida' : 'Prescrição pendente',
      row.allergiesConfirmed ? 'Alergias conferidas' : 'Alergias pendentes',
      row.swallowingConfirmed ? 'Deglutição conferida' : 'Deglutição pendente',
      `Data: ${row.reviewedAt || 'pendente'}`
    ].join(' · ');
    [`${row.patientName}${row.bedNumber ? `\n${row.bedNumber}` : '\nLeito pendente'}`, `${(row.dietType || (row.specialDiet ? 'special' : 'common')) === 'special' ? 'DIETA ESPECIAL' : 'DIETA COMUM'}\n${[row.dietType === 'common' ? '' : row.specialDiet, row.comorbidities ? `Condições registradas: ${row.comorbidities}` : ''].filter(Boolean).join('\n') || 'Não informado'}`, row.texture || 'Não informado', row.liquidsTexture || 'Não informado', row.allergies || 'Não informado', [row.risks, row.substitutions ? `Substituições: ${row.substitutions}` : '', row.hydration ? `Hidratação: ${row.hydration}` : ''].filter(Boolean).join('\n') || 'Não informado', review].forEach(value => {
      const cell = document.createElement('td'); cell.textContent = value; tr.append(cell);
    });
    body.append(tr);
  });
  table.append(body); view.append(title, status, notice, legalBasis, table);
  window.print();
});
window.addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });

async function start() {
  try {
    if (!/^[a-z0-9][a-z0-9._-]{2,127}$/.test(institutionId) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Instituição ou mês inválido.');
    await refreshSession();
    const [patients, monthly, result] = await Promise.all([request(`/api/menus/${encodeURIComponent(institutionId)}/patients`),request(endpoint),request(`${endpoint}/diet-map`)]);
    if (patients.organization !== monthly.menu?.organization || !Array.isArray(patients.patients) || !monthly.menu || !result.map) throw new Error('Dados institucionais incompletos.');
    roster = patients.patients.sort((a,b) => a.name.localeCompare(b.name,'pt-BR'));
    menu = monthly.menu; map = result.map; revision = map.revision || '';
    document.getElementById('map-context').textContent = `${menu.institutionName} · ${menu.organization} · ${month}`;
    document.getElementById('map-patients-title').textContent = `Pacientes da ${menu.organization}`;
    document.getElementById('map-history').hidden = institutionId !== 'geronvida';
    document.getElementById('map-import-label').hidden = institutionId !== 'geronvida';
    document.getElementById('back-to-menu').href = `./cardapio.html?institution=${encodeURIComponent(institutionId)}&month=${encodeURIComponent(month)}`;
    document.title = `Mapa de dietas · ${menu.institutionName} · OCTN`;
    if (result.source === 'initial' && result.legacyAdaptations?.length) {
      const names = new Map(roster.map(patient => [patient.login, patient.name]));
      map.residents = result.legacyAdaptations.filter(old => names.has(old.patientLogin)).map(old => ({
        patientLogin:old.patientLogin, patientName:names.get(old.patientLogin), bedNumber:'', comorbidities:'', specialDiet:old.specialDiet || '',
        texture:old.texture || '', liquidsTexture:'', allergies:'', risks:old.risks || '', substitutions:old.substitutions || '', hydration:'',
        reviewedAt:'', residenceConfirmed:false, dietOrderConfirmed:false, allergiesConfirmed:false, swallowingConfirmed:false, adjustments:[],
      }));
      dirty = true;
      message(`${map.residents.length} adaptações anteriores trazidas para o mapa. Confirme o prontuário e salve o mapa separado.`);
    } else if (result.source === 'legacy_needs_menu') {
      message('A revisão anterior foi retirada: confira e aprove o cardápio técnico e o censo antes de revisar este mapa.');
    } else message('Mapa de dietas carregado. Selecione um paciente pelo nome.');
    fillPage();
    if (dirty) document.getElementById('map-save-state').textContent = 'Importação pendente de revisão';
  } catch (error) { message(error.message, true); }
}
start();



