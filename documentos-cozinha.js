const printButtons = document.querySelectorAll('[data-print]');
function preparePrint(id) {
  document.querySelectorAll('.doc-card').forEach(card => card.classList.toggle('active-print', card.id === id));
  document.title = `${id === 'ficha-tecnica' ? 'Ficha Técnica' : 'Mapa de Derivações'} · OCTN`;
  window.print();
}
printButtons.forEach(button => button.addEventListener('click', () => preparePrint(button.dataset.print)));
document.getElementById('add-ingredient').addEventListener('click', () => {
  const row = document.createElement('tr');
  ['Ingrediente cru','Quantidade','Unidade','Fator de correção ou observação'].forEach(label => {
    const cell = document.createElement('td'); const input = document.createElement('input'); input.setAttribute('aria-label', label); cell.append(input); row.append(cell);
  });
  document.getElementById('ingredients').append(row);
});
document.getElementById('add-derivation').addEventListener('click', () => {
  const row = document.createElement('tr');
  [['Condição ou dieta prescrita','textarea'],['Preparação-base','input'],['Derivação necessária','textarea'],['Substituição ou porção','textarea'],['Observação de consistência e oferta','textarea']].forEach(([label,type]) => {
    const cell = document.createElement('td'); const input = document.createElement(type); input.setAttribute('aria-label', label); if (type === 'textarea') input.rows = 2; cell.append(input); row.append(cell);
  });
  document.getElementById('derivations').append(row);
});
window.addEventListener('afterprint', () => {
  document.querySelectorAll('.doc-card').forEach(card => card.classList.remove('active-print'));
  document.title = 'Documentos técnicos da cozinha · OCTN';
});
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
