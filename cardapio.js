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

function makeAdaptation(record = {}) {
  const row = document.createElement('div');
  row.className = 'adaptation';
  for (const [key,label,limit] of [['patientLogin','Login do residente',128],['texture','Consistência prescrita',120],['risks','Condições a observar',600],['substitutions','Substituições individuais',1000]]) {
    const wrapper = document.createElement('label');
    wrapper.textContent = label;
    const input = key === 'risks' || key === 'substitutions' ? document.createElement('textarea') : document.createElement('input');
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
    document.querySelectorAll('.adaptation').forEach(row => {
      row.querySelector('[data-key="residenceConfirmed"]').checked = false;
      row.querySelector('[data-key="dietOrderConfirmed"]').checked = false;
      row.querySelector('[data-key="reviewedAt"]').value = '';
    });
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
        const label = document.createElement('label');
        label.textContent = mealLabels[index];
        const textarea = document.createElement('textarea');
        textarea.dataset.meal = key;
        textarea.maxLength = 500;
        textarea.value = day[key] || '';
        label.append(textarea);
        meals.append(label);
      });
      card.append(meals);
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
  dirty = false;
  workspace.hidden = false;
  document.getElementById('save-menu').disabled = false;
  document.getElementById('print-menu').disabled = false;
}

function collect() {
  const days = [...document.querySelectorAll('.day')].map(card => Object.fromEntries([
    ['date',card.dataset.date],
    ...mealKeys.map(key => [key,card.querySelector(`[data-meal="${key}"]`).value.trim()]),
  ]));
  const patientAdaptations = [...document.querySelectorAll('.adaptation')].map(row => Object.fromEntries(
    ['patientLogin','texture','risks','substitutions','reviewedAt'].map(key => [key,row.querySelector(`[data-key="${key}"]`).value.trim()])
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

function preparePrint(current) {
  const printView = document.getElementById('print-view');
  printView.innerHTML = '';
  for (let start=0; start<current.days.length; start+=7) {
    const group=current.days.slice(start,start+7);
    const heading=document.createElement('h2');
    heading.textContent=`Semana ${Math.floor(start/7)+1} · ${group[0].date.slice(8)}/01 a ${group.at(-1).date.slice(8)}/01`;
    printView.append(heading);
    const table=document.createElement('table');
    table.innerHTML=`<thead><tr><th>Dia</th>${mealLabels.map(label=>`<th>${esc(label)}</th>`).join('')}</tr></thead><tbody>${group.map(day=>`<tr><td>${esc(day.date.slice(8))}/01</td>${mealKeys.map(key=>`<td>${esc(day[key])}</td>`).join('')}</tr>`).join('')}</tbody>`;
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
      ? 'Minuta inicial carregada. Revise e salve para registrá-la no sistema.'
      : 'Cardápio carregado do sistema.');
    fillForm();
  } catch(error){setMessage(error.message,true);}
}
start();
