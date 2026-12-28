import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getFirestore, collection, addDoc, onSnapshot, query, where, orderBy, doc, deleteDoc, getDocs, updateDoc, serverTimestamp, writeBatch, Timestamp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

// --- CONFIGURAÇÃO DO FIREBASE ---
const firebaseConfig = {
    apiKey: "AIzaSyCsvNMfta3Y2sQUxYHunCIyTcrrH6eT6j8",
    authDomain: "projetoz-do-vini.firebaseapp.com",
    projectId: "projetoz-do-vini",
    storageBucket: "projetoz-do-vini.firebasestorage.app",
    messagingSenderId: "183074290629",
    appId: "1:183074290629:web:1823c0f0428d2d9bc869ac"
};

// Inicialização
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// --- VARIÁVEIS DE ESTADO ---
let planosLocal = {};      // Armazena os planos para busca rápida ao lançar cortes
let docAtivoId = null;     // ID do cliente selecionado no modal
let saldoTemp = 0;         // Controle temporário de saldo de cortes
let restanteTemp = 0;      // Controle temporário de valor pendente
let deferredPrompt;        // Armazena o evento de instalação do PWA
let vendasAbertas = [];    // Vendas do caixa aberto (para o faturamento do mês)
let fechamentos = [];      // Histórico de fechamentos
let clientes = [];         // Atendimentos carregados (busca e avisos)
let situacao = "";         // pago | parte | depois
let lancadoEm = 0;         // Hora do último lançamento
let avisoTimer;
const carregados = new Set(); // Quais coleções já chegaram do Firebase

// --- UTILITÁRIOS ---
const $ = (id) => document.getElementById(id);
const moeda = (v) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// Aceita "1.500", "1.234,50", "80,5", "80.50" e "R$ 80". Letras e negativos são recusados
const lerValor = (texto) => {
    const t = String(texto).replace(/R\$|\s/g, '');
    if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(t)) return parseFloat(t.replace(/\./g, '').replace(',', '.'));
    if (/^\d+([.,]\d{1,2})?$/.test(t)) return parseFloat(t.replace(',', '.'));
    return NaN;
};
const centavos = (v) => Math.round((Number(v) || 0) * 100) / 100;
const textoValor = (v) => centavos(v).toFixed(2).replace('.', ',');

// O Firestore grava primeiro no aparelho; não esperar o servidor evita travar sem internet
const gravar = (promessa) => promessa.catch(erro => {
    console.error(erro);
    alert("O servidor recusou a gravação. Confira os dados e tente de novo.");
});

// Data do Firestore (ou de backup). Sem data = gravação ainda pendente, conta como agora
const paraData = (d) => d && d.seconds ? new Date(d.seconds * 1000) : new Date();
const noMesAtual = (d) => {
    const data = paraData(d), hoje = new Date();
    return data.getMonth() === hoje.getMonth() && data.getFullYear() === hoje.getFullYear();
};

// Cria elementos usando textContent, para nomes digitados nunca virarem HTML
const el = (tag, classe, texto) => {
    const node = document.createElement(tag);
    if (classe) node.className = classe;
    if (texto !== undefined) node.textContent = texto;
    return node;
};

// Mostra a lista ou o aviso de vazio
const alternar = (lista, vazio, temItens) => {
    $(lista).hidden = !temItens;
    $(vazio).hidden = temItens;
};

// Evita registro em dobro com toques repetidos
const comBloqueio = async (botao, acao) => {
    botao.disabled = true;
    try { await acao(); }
    catch (erro) { console.error(erro); alert("Não foi possível salvar. Tente novamente."); }
    finally { botao.disabled = false; }
};

// --- LÓGICA PWA (INSTALAÇÃO NO CELULAR) ---
// Guarda o convite de instalação para usar na linha "Instalar no celular"
window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
});

// --- SEGURANÇA E ACESSO ---
// Verifica se o usuário está logado antes de liberar o sistema
onAuthStateChanged(auth, user => {
    if(user) { 
        const display = document.getElementById('user-display');
        if(display) { display.innerText = user.email.split('@')[0]; display.classList.remove('sk'); }
        core(); // Inicia o monitoramento de dados
    } else { 
        window.location.href = "index.html"; // Expulsa se não estiver logado
    }
});

// --- SKELETON LOADING ---
const tirarSkeleton = (...ids) => ids.forEach(id => $(id).classList.remove('sk'));
const chegou = (nome) => {
    carregados.add(nome);
    if (carregados.has('vendas') && carregados.has('historico')) tirarSkeleton('r-faturamento');
};
// Se a leitura falhar, o esqueleto não pode ficar girando para sempre
const falhou = (erro) => {
    console.error(erro);
    document.querySelectorAll('.sk').forEach(n => { n.classList.remove('sk'); n.textContent = "—"; });
    document.querySelectorAll('[aria-busy]').forEach(n => { n.removeAttribute('aria-busy'); n.replaceChildren(el('div', 'row', 'Não foi possível carregar. Reabra o app.')); });
    avisar("Não foi possível carregar os dados.");
};
const pronto = (id) => $(id).removeAttribute('aria-busy');

// --- DATAS DOS CORTES ---
const dataCurta = (d) => paraData(d).toLocaleDateString('pt-BR');
const hojeISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const cortesEmOrdem = (c) => [...(c.cortes || [])].sort((a, b) => b.data.seconds - a.data.seconds);

// --- MOTOR PRINCIPAL (DADOS EM TEMPO REAL) ---
function core() {
    const uid = auth.currentUser.uid;

    // 1. MONITORAR CAIXA DO DIA (Vendas_dia)
    onSnapshot(query(collection(db, "vendas_dia"), where("userId", "==", uid)), snap => {
        let cx = { Pix: 0, Dinheiro: 0, Débito: 0, Crédito: 0, Total: 0 };
        vendasAbertas = [];
        snap.forEach(d => {
            const v = d.data();
            vendasAbertas.push({ ...v, id: d.id });
            if(cx[v.metodo] !== undefined) cx[v.metodo] += v.valor;
            cx.Total += v.valor;
        });
        // Atualiza a UI das Finanças
        $('f-total').innerText = moeda(cx.Total);
        $('f-pix').innerText = moeda(cx.Pix);
        $('f-dinheiro').innerText = moeda(cx.Dinheiro);
        $('f-debito').innerText = moeda(cx.Débito);
        $('f-credito').innerText = moeda(cx.Crédito);
        tirarSkeleton('f-total', 'f-pix', 'f-dinheiro', 'f-debito', 'f-credito');
        chegou('vendas');
        atualizarFaturamento();
    }, falhou);

    // 2. MONITORAR LISTA DE PLANOS
    onSnapshot(query(collection(db, "planos"), where("userId", "==", uid)), snap => {
        const sel = $('c-plano');
        const pList = $('lista-planos-gestao');
        const escolhido = sel.value;
        planosLocal = {};
        sel.replaceChildren(new Option("Escolha o serviço", ""));
        pList.replaceChildren();
        snap.forEach(d => {
            const p = d.data();
            planosLocal[d.id] = p;
            sel.add(new Option(`${p.nome} · ${moeda(p.preco)}`, d.id));

            const linha = el('div', 'row');
            const info = el('div', 'info', p.nome);
            info.append(el('small', '', `${moeda(p.preco)} · ${p.cortes} cortes`));
            const remover = el('button', 'row-action', 'Remover');
            remover.type = 'button';
            remover.onclick = () => excluir("planos", d.id, "Deseja excluir este plano?");
            linha.append(info, remover);
            pList.append(linha);
        });
        if (planosLocal[escolhido]) sel.value = escolhido;
        atualizarPagamento();
        pronto('lista-planos-gestao');
        alternar('lista-planos-gestao', 'vazio-planos', !snap.empty);
    }, falhou);

    // 3. MONITORAR ATENDIMENTOS E DEVEDORES
    onSnapshot(query(collection(db, "atendimentos"), where("userId", "==", uid), orderBy("data", "desc")), snap => {
        clientes = [];
        snap.forEach(d => clientes.push({ ...d.data(), id: d.id }));
        tirarSkeleton('total-receber', 'r-atendimentos');
        ['lista-clientes-atendidos', 'lista-somente-devedores'].forEach(pronto);
        desenharClientes();
        desenharCortes();
    }, falhou);

    // 4. MONITORAR HISTÓRICO E GRÁFICO (Performance)
    onSnapshot(query(collection(db, "historico_fechamentos"), where("userId", "==", uid), orderBy("data", "asc")), snap => {
        fechamentos = [];
        snap.forEach(d => fechamentos.push(d.data()));

        // Desenha as barras do gráfico (últimos 7 fechamentos)
        const grafico = $('grafico-performance');
        const recentes = fechamentos.slice(-7);
        const maior = Math.max(0, ...recentes.map(h => h.totalDia));
        grafico.classList.toggle('is-empty', recentes.length === 0);
        grafico.replaceChildren();
        if (!recentes.length) grafico.textContent = "Gráfico de faturamento por dia";
        recentes.forEach(h => {
            const coluna = el('div', 'bar');
            coluna.title = moeda(h.totalDia);
            const barra = el('i');
            barra.style.height = `${maior > 0 ? (h.totalDia / maior) * 85 : 0}%`;
            coluna.append(barra, el('span', '', paraData(h.data).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })));
            grafico.append(coluna);
        });

        // Preenche a lista de fechamentos passados
        const lista = $('lista-historico-detalhado');
        lista.replaceChildren();
        [...fechamentos].reverse().forEach(h => {
            const linha = el('div', 'row');
            linha.append(el('span', '', paraData(h.data).toLocaleDateString('pt-BR')), el('span', 'value gold', moeda(h.totalDia)));
            lista.append(linha);
        });
        pronto('lista-historico-detalhado');
        alternar('lista-historico-detalhado', 'vazio-historico', fechamentos.length > 0);
        chegou('historico');
        atualizarFaturamento();
    }, falhou);
}

// Fechamentos do mês + vendas do caixa ainda aberto
function atualizarFaturamento() {
    const fechado = fechamentos.filter(h => noMesAtual(h.data)).reduce((s, h) => s + h.totalDia, 0);
    const aberto = vendasAbertas.filter(v => noMesAtual(v.data)).reduce((s, v) => s + v.valor, 0);
    $('r-faturamento').innerText = moeda(fechado + aberto);
}

// Linha de cliente: nome, serviço, cortes e a situação do pagamento
function linhaCliente(c) {
    const restante = centavos(c.restante);
    const botao = el('button', 'row');
    botao.type = 'button';
    const info = el('span', 'info', c.nome);
    info.append(el('small', '', `${c.servico ? c.servico + ' · ' : ''}${c.saldo || 0} cortes restantes`));
    const ultimo = cortesEmOrdem(c)[0];
    if (ultimo) info.append(el('small', '', `Último corte: ${dataCurta(ultimo.data)}`));
    const [classe, texto] = restante > 0 ? ['red', `Falta pagar ${moeda(restante)}`]
        : c.valorTotal > 0 ? ['paid', `Pago ${moeda(c.valorTotal)}`]
        : ['muted', 'Sem valor'];
    botao.append(info, el('span', `value ${classe}`, texto));
    botao.onclick = () => abrirAcao(c.id);
    return botao;
}

function desenharClientes() {
    const devedores = clientes.filter(c => centavos(c.restante) > 0);
    const busca = $('c-busca').value.trim().toLowerCase();
    const visiveis = clientes.filter(c => String(c.nome).toLowerCase().includes(busca));

    $('lista-clientes-atendidos').replaceChildren(...visiveis.map(linhaCliente));
    if (clientes.length && !visiveis.length) $('lista-clientes-atendidos').append(el('div', 'row', 'Nenhum cliente com esse nome'));
    $('lista-somente-devedores').replaceChildren(...devedores.map(linhaCliente));
    $('nomes-clientes').replaceChildren(...[...new Set(clientes.map(c => c.nome))].map(n => new Option(n)));

    $('total-receber').innerText = moeda(devedores.reduce((s, c) => s + c.restante, 0));
    $('r-atendimentos').innerText = clientes.filter(c => noMesAtual(c.data)).length;
    $('c-busca').hidden = clientes.length === 0;
    alternar('lista-clientes-atendidos', 'vazio-clientes', clientes.length > 0);
    alternar('lista-somente-devedores', 'msg-limpo', devedores.length > 0);
    avisarDivida();
}

// --- CADASTRO DO CLIENTE ---
function avisarDivida() {
    const nome = $('c-nome').value.trim().toLowerCase();
    const divida = clientes.filter(c => nome && String(c.nome).toLowerCase() === nome).reduce((s, c) => s + centavos(c.restante), 0);
    $('c-aviso').hidden = !(divida > 0);
    $('c-aviso').textContent = `Atenção: este cliente já deve ${moeda(divida)}.`;
}

// Mostra só os campos necessários e quanto ainda falta pagar
function atualizarPagamento() {
    const p = planosLocal[$('c-plano').value];
    const preco = p ? centavos(p.preco) : 0;
    const recebido = situacao === "pago" ? preco : situacao === "parte" ? lerValor($('c-recebido').value || "0") : 0;

    $('c-valor').textContent = moeda(preco);
    document.querySelectorAll('[data-situacao]').forEach(b => b.setAttribute('aria-pressed', b.dataset.situacao === situacao));
    $('campo-recebido').hidden = situacao !== "parte";
    $('campo-metodo').hidden = situacao !== "pago" && situacao !== "parte";

    const status = $('c-status');
    status.hidden = !(p && situacao);
    if (status.hidden) return;
    const falta = centavos(preco - recebido);
    status.className = 'status';
    if (isNaN(recebido) || recebido > preco) status.textContent = "Confira o valor recebido.";
    else if (falta > 0) { status.classList.add('deve'); status.textContent = `Falta pagar ${moeda(falta)}`; }
    else { status.classList.add('pago'); status.textContent = preco > 0 ? `Pago ${moeda(preco)}` : "Serviço sem valor"; }
}

document.querySelectorAll('[data-situacao]').forEach(b => b.onclick = () => { situacao = b.dataset.situacao; atualizarPagamento(); });
$('c-plano').onchange = atualizarPagamento;
$('c-recebido').oninput = atualizarPagamento;
$('c-nome').oninput = avisarDivida;
$('c-busca').oninput = desenharClientes;

// --- NAVEGAÇÃO ---
// Relatórios e Planos ficam dentro de "Mais"
const tab = (id) => {
    const menu = ['aba-relatorios', 'aba-planos'].includes(id) ? 'aba-mais' : id;
    document.querySelectorAll('.section').forEach(s => s.classList.toggle('active', s.id === id));
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === menu));
    document.querySelector('main').scrollTop = 0;
};
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => tab(b.dataset.tab));

// Logout
$('btnSair').onclick = () => { if(confirm("Deseja sair do sistema?")) signOut(auth); };

// Deletar Plano ou Atendimento
const excluir = (colecao, id, pergunta) => {
    if (confirm(pergunta)) gravar(deleteDoc(doc(db, colecao, id)));
};

// --- PAINEL DO CLIENTE (PAGAMENTO / SALDO) ---
const fecharModal = () => $('modalAcao').classList.remove('open');

// O valor recebido começa vazio: mexer só no saldo não pode registrar pagamento
const abrirAcao = (id) => {
    const c = clientes.find(x => x.id === id);
    if (!c || Date.now() - lancadoEm < 700) return;
    docAtivoId = id; saldoTemp = c.saldo || 0; restanteTemp = centavos(c.restante);
    $('modalNome').innerText = c.nome;
    $('modalSaldoNum').innerText = saldoTemp;
    $('modalStatus').textContent = restanteTemp > 0 ? `Falta pagar ${moeda(restanteTemp)}` : "Nada a pagar";
    $('modalStatus').className = `status ${restanteTemp > 0 ? 'deve' : 'pago'}`;
    $('modalPagamento').hidden = !(restanteTemp > 0);
    $('modalPgValor').value = "";
    $('modalPgMetodo').value = "";
    $('modalCorteData').value = $('modalCorteData').max = hojeISO();
    $('modalAcao').classList.add('open');
    desenharCortes();
};

// Histórico de cortes do cliente aberto
function desenharCortes() {
    const c = clientes.find(x => x.id === docAtivoId);
    if (!c || !$('modalAcao').classList.contains('open')) return;
    const linhas = cortesEmOrdem(c).map(corte => {
        const linha = el('div', 'row');
        const apagar = el('button', 'row-action', 'Apagar');
        apagar.type = 'button';
        apagar.onclick = () => apagarCorte(corte);
        linha.append(el('span', '', dataCurta(corte.data)), apagar);
        return linha;
    });
    $('modalCortes').replaceChildren(...(linhas.length ? linhas : [el('div', 'row', 'Nenhum corte registrado')]));
    $('btnCorte').disabled = !(saldoTemp > 0);
}

// Grava a data do corte no Firebase e desconta 1 do saldo (salva na hora)
$('btnCorte').onclick = () => {
    const c = clientes.find(x => x.id === docAtivoId);
    const dia = $('modalCorteData').value;
    if (!c || !(saldoTemp > 0)) return alert("Este cliente não tem cortes no saldo.");
    if (!dia || dia > hojeISO()) return alert("Escolha uma data até hoje.");
    // Corte de hoje guarda a hora atual; corte de outro dia guarda meio-dia
    const quando = dia === hojeISO() ? new Date() : new Date(`${dia}T12:00:00`);
    const texto = quando.toLocaleDateString('pt-BR');
    const repetido = (c.cortes || []).some(x => dataCurta(x.data) === texto);
    if (repetido && !confirm(`Já existe um corte em ${texto}. Registrar outro?`)) return;

    saldoTemp -= 1;
    $('modalSaldoNum').innerText = saldoTemp;
    const cortes = [...(c.cortes || []), { data: Timestamp.fromDate(quando) }];
    avisar(`${c.nome}: corte de ${texto} salvo`);
    gravar(updateDoc(doc(db, "atendimentos", c.id), { cortes, saldo: saldoTemp }));
};

// Apagar um corte lançado por engano devolve 1 ao saldo
function apagarCorte(corte) {
    const c = clientes.find(x => x.id === docAtivoId);
    if (!c || !confirm(`Apagar o corte de ${dataCurta(corte.data)} e devolver 1 ao saldo?`)) return;
    saldoTemp += 1;
    $('modalSaldoNum').innerText = saldoTemp;
    gravar(updateDoc(doc(db, "atendimentos", c.id), { cortes: c.cortes.filter(x => x !== corte), saldo: saldoTemp }));
}

// Ajustar Saldo de Cortes dentro do Modal
const ajustarSaldo = (val) => {
    saldoTemp = Math.max(0, saldoTemp + val);
    $('modalSaldoNum').innerText = saldoTemp;
    $('btnCorte').disabled = !(saldoTemp > 0);
};
$('btnMenos').onclick = () => ajustarSaldo(-1);
$('btnMais').onclick = () => ajustarSaldo(1);
$('btnQuitar').onclick = () => { $('modalPgValor').value = textoValor(restanteTemp); };
$('btnCancelar').onclick = fecharModal;

// Remover o atendimento também tira do caixa aberto o que ele pagou
$('btnRemover').onclick = () => {
    const vendas = vendasAbertas.filter(v => v.atendimentoId === docAtivoId);
    const total = vendas.reduce((s, v) => s + v.valor, 0);
    if (!confirm(total > 0 ? `Excluir este atendimento e tirar ${moeda(total)} do caixa de hoje?` : "Deseja excluir este atendimento?")) return;
    const lote = writeBatch(db);
    lote.delete(doc(db, "atendimentos", docAtivoId));
    vendas.forEach(v => lote.delete(doc(db, "vendas_dia", v.id)));
    gravar(lote.commit());
    fecharModal();
};

// Salvar alterações do Modal (Pagamento + Saldo)
$('btnConfirmar').onclick = () => {
    if (!$('modalAcao').classList.contains('open')) return;
    const texto = restanteTemp > 0 ? $('modalPgValor').value.trim() : "";
    const vPg = texto ? lerValor(texto) : 0;
    const met = $('modalPgMetodo').value;
    if (isNaN(vPg)) return alert("Digite um valor válido.");
    if (vPg > restanteTemp) return alert(`Falta pagar só ${moeda(restanteTemp)}. Confira o valor.`);
    if (vPg > 0 && !met) return alert("Escolha a forma de pagamento.");

    const lote = writeBatch(db);
    if (vPg > 0) {
        lote.set(doc(collection(db, "vendas_dia")), {
            valor: vPg, metodo: met, atendimentoId: docAtivoId, userId: auth.currentUser.uid, data: serverTimestamp()
        });
    }
    lote.update(doc(db, "atendimentos", docAtivoId), { saldo: saldoTemp, restante: centavos(restanteTemp - vPg) });
    fecharModal();
    gravar(lote.commit());
};

// --- INTERAÇÕES COM ELEMENTOS DA PÁGINA ---

// 1. LANÇAR NOVO ATENDIMENTO
$('btnSalvarCorte').onclick = () => {
    const nome = $('c-nome').value.trim();
    const p = planosLocal[$('c-plano').value];
    const metodo = $('c-pagamento').value;
    if (!nome) return alert("Digite o nome do cliente.");
    if (!p) return alert("Escolha o serviço. Se não houver nenhum, crie um plano em Mais.");
    if (!situacao) return alert("Marque: Pago, Pagou parte ou Falta pagar.");

    const preco = centavos(p.preco);
    let recebido = situacao === "pago" ? preco : 0;
    if (situacao === "parte") {
        recebido = lerValor($('c-recebido').value);
        if (!(recebido > 0)) return alert("Digite quanto o cliente pagou. Se não pagou nada, marque Falta pagar.");
        if (recebido >= preco) return alert(`O serviço custa ${moeda(preco)}. Se pagou tudo, marque Pago.`);
    }
    if (recebido > 0 && !metodo) return alert("Escolha a forma de pagamento.");

    const fezCorte = $('c-corte-hoje').checked && p.cortes > 0;
    const userId = auth.currentUser.uid;
    const atendimento = doc(collection(db, "atendimentos"));
    const lote = writeBatch(db); // Grava o atendimento e a venda juntos
    lote.set(atendimento, {
        nome, servico: p.nome, valorTotal: preco, restante: centavos(preco - recebido), saldo: (p.cortes || 0) - (fezCorte ? 1 : 0),
        cortes: fezCorte ? [{ data: Timestamp.fromDate(new Date()) }] : [],
        userId, data: serverTimestamp()
    });
    if (recebido > 0) {
        lote.set(doc(collection(db, "vendas_dia")), {
            valor: recebido, metodo, atendimentoId: atendimento.id, userId, data: serverTimestamp()
        });
    }
    // Limpa antes de gravar: um segundo toque não encontra nada para repetir
    $('c-nome').value = $('c-plano').value = $('c-pagamento').value = $('c-recebido').value = "";
    $('c-corte-hoje').checked = true;
    situacao = "";
    atualizarPagamento();
    avisarDivida();
    lancadoEm = Date.now();
    avisar(recebido < preco ? `${nome}: falta pagar ${moeda(preco - recebido)}` : `${nome}: atendimento pago`);
    gravar(lote.commit());
};

// Aviso rápido na tela
function avisar(texto) {
    $('aviso').textContent = texto;
    $('aviso').classList.add('visivel');
    clearTimeout(avisoTimer);
    avisoTimer = setTimeout(() => $('aviso').classList.remove('visivel'), 2500);
}

// 2. CRIAR NOVO PLANO
$('btnNovoPlano').onclick = () => {
    const nome = $('p-nome').value.trim();
    const preco = lerValor($('p-preco').value);
    const cortes = Number($('p-cortes').value);
    if (!nome) return alert("Digite o nome do plano.");
    if (!(preco > 0)) return alert("O valor do plano precisa ser maior que zero.");
    if (!Number.isInteger(cortes) || cortes < 1) return alert("A quantidade de cortes precisa ser 1 ou mais.");
    $('p-nome').value = $('p-preco').value = $('p-cortes').value = "";
    gravar(addDoc(collection(db, "planos"), { nome, preco, cortes, userId: auth.currentUser.uid }));
};

// 3. ENCERRAR CAIXA (SALVAR NO HISTÓRICO)
$('btnFecharCaixa').onclick = () => {
    const vendas = [...vendasAbertas];
    if (!vendas.length) return alert("O caixa já está vazio!");
    if (!confirm("Encerrar o caixa de hoje e salvar no histórico?")) return;

    const resumo = { Pix: 0, Dinheiro: 0, Debito: 0, Credito: 0, Total: 0 };
    vendas.forEach(v => {
        const m = v.metodo === "Débito" ? "Debito" : v.metodo === "Crédito" ? "Credito" : v.metodo;
        resumo[m] = centavos(resumo[m] + v.valor);
        resumo.Total = centavos(resumo.Total + v.valor);
    });

    const lote = writeBatch(db); // Histórico e limpeza do caixa juntos
    lote.set(doc(collection(db, "historico_fechamentos")), {
        userId: auth.currentUser.uid, totalDia: resumo.Total, detalhes: resumo, data: serverTimestamp()
    });
    vendas.forEach(v => lote.delete(doc(db, "vendas_dia", v.id)));
    gravar(lote.commit());
    alert("Caixa encerrado com sucesso!");
};

// 4. SISTEMA DE BACKUP (BAIXAR JSON)
document.getElementById('btnBackup').onclick = async () => {
    const uid = auth.currentUser.uid;
    const dados = { atendimentos: [], planos: [], historico_fechamentos: [], vendas_dia: [] };
    const collections = Object.keys(dados);
    
    for (const col of collections) {
        const snap = await getDocs(query(collection(db, col), where("userId", "==", uid)));
        snap.forEach(d => dados[col].push({ ...d.data(), _id: d.id }));
    }

    const blob = new Blob([JSON.stringify(dados, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `Vitinho_da_Navalha_Backup_${new Date().toLocaleDateString('pt-BR').replace(/\//g, '-')}.json`; a.click();
};

// 5. SISTEMA DE IMPORTAÇÃO (SUBIR JSON)
$('btnRestaurar').onclick = () => $('fileInput').click();
document.getElementById('fileInput').onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
        try {
            const dados = JSON.parse(ev.target.result);
            const uid = auth.currentUser.uid;
            if(!confirm("Isso adicionará os dados deste arquivo à sua conta. Confirmar?")) return;

            const novosIds = {};
            const importar = async (col, lista) => {
                for (const { _id, ...item } of lista) {
                    item.userId = uid; // Vincula ao usuário atual
                    if (item.data && item.data.seconds !== undefined) item.data = new Timestamp(item.data.seconds, item.data.nanoseconds || 0);
                    if (item.cortes && Array.isArray(item.cortes)) item.cortes = item.cortes.map(x => ({ data: new Timestamp(x.data.seconds, x.data.nanoseconds || 0) }));
                    if (item.atendimentoId) item.atendimentoId = novosIds[item.atendimentoId] || item.atendimentoId;
                    const novo = await addDoc(collection(db, col), item);
                    if (_id) novosIds[_id] = novo.id;
                }
            };

            // atendimentos antes de vendas_dia, para refazer o vínculo
            for (const col of ["planos", "atendimentos", "historico_fechamentos", "vendas_dia"]) {
                if (dados[col]) await importar(col, dados[col]);
            }

            alert("Importação concluída!"); location.reload();
        } catch (err) { alert("Arquivo JSON inválido ou corrompido."); }
    };
    reader.readAsText(file);
};

// 6. BOTÃO DE INSTALAÇÃO PWA
document.getElementById('btnInstall').onclick = async () => {
    if (deferredPrompt) {
        deferredPrompt.prompt();
        deferredPrompt = null;
    } else {
        alert("Abra o menu do navegador e escolha \"Adicionar à tela inicial\". No iPhone, use o botão Compartilhar do Safari.");
    }
};

// 7. RESET TOTAL DO SISTEMA
document.getElementById('btnResetGeral').onclick = async () => {
    if(!confirm("⚠️ AVISO: Isso apagará TODOS os seus dados do banco de dados permanentemente!")) return;
    const uid = auth.currentUser.uid;
    const colecoes = ["vendas_dia", "atendimentos", "planos", "historico_fechamentos"];
    for (const col of colecoes) {
        const snap = await getDocs(query(collection(db, col), where("userId", "==", uid)));
        await Promise.all(snap.docs.map(d => deleteDoc(doc(db, col, d.id))));
    }
    alert("Sistema reiniciado do zero!"); location.reload();
};
// --- CELULAR: ajusta a altura quando o teclado abre ---
const app_ = document.querySelector('.app');
let alturaCheia = 0, larguraAtual = 0;
const ajustarTela = () => {
    const vv = window.visualViewport;
    if (!vv) return;
    if (vv.width !== larguraAtual) { larguraAtual = vv.width; alturaCheia = 0; } // girou o aparelho
    alturaCheia = Math.max(alturaCheia, vv.height);
    const teclado = alturaCheia - vv.height > 150;
    app_.classList.toggle('teclado', teclado);
    app_.style.height = teclado ? `${vv.height}px` : '';
    app_.style.bottom = teclado ? 'auto' : '';
    if (teclado && document.activeElement?.matches('input, select')) document.activeElement.scrollIntoView({ block: 'center' });
};
window.visualViewport?.addEventListener('resize', ajustarTela);
ajustarTela();
