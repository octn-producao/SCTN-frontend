# OCTN — Frontend público
1
Home institucional da Organização de Consultoria Técnica Nutricional.

## Executar localmente

O projeto é estático e não exige instalação de dependências. Na pasta `frontend`,
execute um servidor HTTP local, por exemplo:

```powershell
python -m http.server 8080
```

Depois, acesse `http://localhost:8080`.

## Agendamento Agendae

- O botão **Agendamento** chama o widget autônomo `integracoes/agendae-booking-widget.js`.
- A interface, a identidade visual e os estilos do modal ficam isolados do OCTN por Shadow DOM.
- Serviços, profissionais e horários são carregados em tempo real pelas rotas `/api/agenda/*` do backend OCTN.
- A confirmação cria a reserva no Agendae e apresenta ao cliente o código de presença retornado pela API.
- Agendamentos, disponibilidade, check-in, agenda, fila e configurações continuam sendo executados e armazenados exclusivamente pelo Agendae.
- O backend OCTN usa a variável secreta `API_AGENDAE_OCTN` para autenticar as chamadas servidor a servidor.
- A chave `ag_live_...` nunca é enviada ao HTML ou ao JavaScript público.
- O pacote e o manual reutilizável ficam em `integracoes/` no repositório `evotechubdev/agendae-frontend`.

## Área profissional

- O login é autenticado pelo backend em `https://backend-a3kp.onrender.com`.
- Cada identificador é convertido pelo backend em `<login>@octn.com.br` antes
  da autenticação e precisa possuir um perfil ativo na coleção `logins`.
- Nenhum token de autenticação é salvo no JavaScript, `localStorage` ou `sessionStorage`.
- A sessão usa cookie seguro e `HttpOnly`, validado pelo backend.
- Nutricionistas editam apenas os próprios relatórios. Clientes visualizam e
  imprimem somente os relatórios associados ao seu login.
- Os relatórios são carregados exclusivamente do armazenamento remoto protegido;
  o frontend não mantém cópia em `localStorage`.
- Fotografias anexadas são processadas pelo backend; credenciais de serviços
  externos nunca são incluídas no frontend.
- PDFs e planilhas são relacionados apenas pelo nome no índice de anexos.
- O botão **Gerar PDF** abre a impressão do navegador; escolha **Salvar como PDF**.
- O usuário correspondente precisa existir no provedor de identidade configurado
  com autenticação por senha habilitada.

## Cardápio mensal institucional

- Em **Formulários → Cardápio mensal**, a nutricionista autorizada abre a minuta de janeiro de 2027 com 31 dias e seis refeições por dia. O seletor no topo permite abrir outro mês ou outra instituição já vinculada ao TratamentoWeb.
- Há visão diária, semanal e mensal, com apresentação simplificada para a cozinha ou técnica. O mapa de dietas individual também permite as três escalas.
- Cada refeição registra quantos residentes e funcionários serão atendidos. O painel operacional soma quantidades por alimento, aplica as substituições confirmadas do mapa, estima compra, custo e saldo do orçamento e desconta o estoque no total mensal. Preços e estoque são informados pela equipe; o custo fica pendente enquanto faltar composição ou preço.
- O cardápio coletivo e as substituições regionais podem ser editados e impressos. O registro individual fica na área profissional e não aparece na impressão geral.
- A minuta coletiva é entregue pelo backend após autenticação. O arquivo privado de adaptações está em `../PRIVATE/geronvida-2027-01-adaptacoes.json` e deve ser importado manualmente após conferir censo e prescrições atuais.
- A consulta ao TratamentoWeb lista pacientes da ORG_0002; ela não determina quem reside hoje na Geronvida. O documento-base menciona 22 residentes e o recorte antigo contém 17 cadastros.
- O cardápio só passa a existir no Firestore após **Salvar no sistema**. O estado de revisão clínica exige conferência registrada pela nutricionista. A assinatura do documento final continua necessária antes da execução.

## Publicação

O workflow `.github/workflows/deploy-pages.yml` publica o conteúdo no GitHub
Pages automaticamente a cada push na branch `main`.
