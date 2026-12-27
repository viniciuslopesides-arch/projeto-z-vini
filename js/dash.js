import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getFirestore, collection, addDoc, onSnapshot, query, where, orderBy, doc, deleteDoc, getDocs, updateDoc, serverTimestamp, writeBatch } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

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

// --- UTILITÁRIOS ---
const $ = (id) => document.getElementById(id);
const moeda = (v) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// Aceita "1.234,50", "1234,50" e "1234.50"
const lerValor = (texto) => {
    const t = String(texto).trim();
    return parseFloat(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
};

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
        if(display) display.innerText = user.email.split('@')[0];
        core(); // Inicia o monitoramento de dados
    } else { 
        window.location.href = "index.html"; // Expulsa se não estiver logado
    }
});

// --- MOTOR PRINCIPAL (DADOS EM TEMPO REAL) ---
function core() {
    const uid = auth.currentUser.uid;

    // 1. MONITORAR CAIXA DO DIA (Vendas_dia)
    onSnapshot(query(collection(db, "vendas_dia"), where("userId", "==", uid)), snap => {
        let cx = { Pix: 0, Dinheiro: 0, Débito: 0, Crédito: 0, Total: 0 };
        vendasAbertas = [];
        snap.forEach(d => {
            const v = d.data();
            vendasAbertas.push(v);
            if(cx[v.metodo] !== undefined) cx[v.metodo] += v.valor;
            cx.Total += v.valor;
        });
        // Atualiza a UI das Finanças
        $('f-total').innerText = moeda(cx.Total);
        $('f-pix').innerText = moeda(cx.Pix);
        $('f-dinheiro').innerText = moeda(cx.Dinheiro);
        $('f-debito').innerText = moeda(cx.Débito);
        $('f-credito').innerText = moeda(cx.Crédito);
        atualizarFaturamento();
    });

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
        alternar('lista-planos-gestao', 'vazio-planos', !snap.empty);
    });

    // 3. MONITORAR ATENDIMENTOS E DEVEDORES
    onSnapshot(query(collection(db, "atendimentos"), where("userId", "==", uid), orderBy("data", "desc")), snap => {
        const listC = $('lista-clientes-atendidos');
        const listD = $('lista-somente-devedores');
        listC.replaceChildren();
        listD.replaceChildren();
        let total = 0, doMes = 0;

        snap.forEach(d => {
            const c = d.data(); const id = d.id;
            const devendo = c.restante > 0;
            const linha = () => {
                const botao = el('button', 'row');
                botao.type = 'button';
                const info = el('span', 'info', c.nome);
                info.append(el('small', '', `${c.servico ? c.servico + ' · ' : ''}${c.saldo} cortes restantes`));
                botao.append(info, el('span', devendo ? 'value red' : 'value muted', devendo ? `Falta ${moeda(c.restante)}` : 'Pago'));
                botao.onclick = () => abrirAcao(id, c.nome, c.saldo, c.restante);
                return botao;
            };
            listC.append(linha());
            if (devendo) { total += c.restante; listD.append(linha()); }
            if (noMesAtual(c.data)) doMes++;
        });

        $('total-receber').innerText = moeda(total);
        $('r-atendimentos').innerText = doMes;
        alternar('lista-clientes-atendidos', 'vazio-clientes', !snap.empty);
        alternar('lista-somente-devedores', 'msg-limpo', listD.childElementCount > 0);
    });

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
        alternar('lista-historico-detalhado', 'vazio-historico', fechamentos.length > 0);
        atualizarFaturamento();
    });
}

// Fechamentos do mês + vendas do caixa ainda aberto
function atualizarFaturamento() {
    const fechado = fechamentos.filter(h => noMesAtual(h.data)).reduce((s, h) => s + h.totalDia, 0);
    const aberto = vendasAbertas.filter(v => noMesAtual(v.data)).reduce((s, v) => s + v.valor, 0);
    $('r-faturamento').innerText = moeda(fechado + aberto);
}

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

// Deletar Atendimento ou Plano
const excluir = async (colecao, id, pergunta) => {
    if (!confirm(pergunta)) return false;
    await deleteDoc(doc(db, colecao, id));
    return true;
};

// --- PAINEL DO CLIENTE (PAGAMENTO / SALDO) ---
const fecharModal = () => $('modalAcao').classList.remove('open');

const abrirAcao = (id, nome, saldo, restante) => {
    docAtivoId = id; saldoTemp = saldo; restanteTemp = restante;
    $('modalNome').innerText = nome;
    $('modalSaldoNum').innerText = saldo;
    $('modalPgValor').value = restante > 0 ? restante.toFixed(2).replace('.', ',') : "";
    $('modalAcao').classList.add('open');
};

// Ajustar Saldo de Cortes dentro do Modal
const ajustarSaldo = (val) => {
    saldoTemp = Math.max(0, saldoTemp + val);
    $('modalSaldoNum').innerText = saldoTemp;
};
$('btnMenos').onclick = () => ajustarSaldo(-1);
$('btnMais').onclick = () => ajustarSaldo(1);
$('btnCancelar').onclick = fecharModal;
$('btnRemover').onclick = async () => {
    if (await excluir("atendimentos", docAtivoId, "Deseja excluir este atendimento?")) fecharModal();
};

// Salvar alterações do Modal (Pagamento + Redução de Saldo)
$('btnConfirmar').onclick = (e) => comBloqueio(e.currentTarget, async () => {
    const vPg = lerValor($('modalPgValor').value || "0");
    const met = $('modalPgMetodo').value;
    if (isNaN(vPg)) return alert("Digite um valor válido.");
    if(vPg > 0) {
        await addDoc(collection(db, "vendas_dia"), {
            valor: vPg, metodo: met, userId: auth.currentUser.uid, data: serverTimestamp()
        });
        restanteTemp = Math.max(0, restanteTemp - vPg);
    }
    await updateDoc(doc(db, "atendimentos", docAtivoId), { saldo: saldoTemp, restante: restanteTemp });
    fecharModal();
});

// --- INTERAÇÕES COM ELEMENTOS DA PÁGINA ---

// 1. LANÇAR NOVO ATENDIMENTO
$('btnSalvarCorte').onclick = (e) => comBloqueio(e.currentTarget, async () => {
    const nome = $('c-nome').value.trim();
    const p = planosLocal[$('c-plano').value];
    const pagamento = $('c-pagamento').value;
    if(!nome || !p || !pagamento) return alert("Preencha o cliente, o serviço e o pagamento!");

    const userId = auth.currentUser.uid;
    const pago = pagamento !== "depois";
    const lote = writeBatch(db); // Grava o atendimento e a venda juntos
    lote.set(doc(collection(db, "atendimentos")), {
        nome, servico: p.nome, valorTotal: p.preco, restante: pago ? 0 : p.preco, saldo: p.cortes,
        userId, data: serverTimestamp()
    });
    if (pago && p.preco > 0) {
        lote.set(doc(collection(db, "vendas_dia")), {
            valor: p.preco, metodo: pagamento, userId, data: serverTimestamp()
        });
    }
    await lote.commit();
    $('c-nome').value = ""; $('c-plano').value = ""; $('c-pagamento').value = "";
});

// 2. CRIAR NOVO PLANO
$('btnNovoPlano').onclick = (e) => comBloqueio(e.currentTarget, async () => {
    const nome = $('p-nome').value.trim();
    const preco = lerValor($('p-preco').value);
    const cortes = parseInt($('p-cortes').value, 10);
    if(!nome || isNaN(preco) || isNaN(cortes)) return alert("Preencha os dados do plano corretamente!");
    await addDoc(collection(db, "planos"), { nome, preco, cortes, userId: auth.currentUser.uid });
    $('p-nome').value = ""; $('p-preco').value = ""; $('p-cortes').value = "";
});

// 3. ENCERRAR CAIXA (SALVAR NO HISTÓRICO)
document.getElementById('btnFecharCaixa').onclick = async () => {
    const uid = auth.currentUser.uid;
    const snap = await getDocs(query(collection(db, "vendas_dia"), where("userId", "==", uid)));
    if(snap.empty) return alert("O caixa já está vazio!");
    if(!confirm("Encerrar o caixa de hoje e salvar no histórico?")) return;

    let resumo = { Pix: 0, Dinheiro: 0, Debito: 0, Credito: 0, Total: 0 };
    snap.forEach(d => {
        const v = d.data();
        const m = v.metodo === "Débito" ? "Debito" : v.metodo === "Crédito" ? "Credito" : v.metodo;
        resumo[m] += v.valor; resumo.Total += v.valor;
    });

    await addDoc(collection(db, "historico_fechamentos"), {
        userId: uid, totalDia: resumo.Total, detalhes: resumo, data: serverTimestamp()
    });

    const promessas = snap.docs.map(d => deleteDoc(doc(db, "vendas_dia", d.id)));
    await Promise.all(promessas);
    alert("Caixa encerrado com sucesso!");
};

// 4. SISTEMA DE BACKUP (BAIXAR JSON)
document.getElementById('btnBackup').onclick = async () => {
    const uid = auth.currentUser.uid;
    const dados = { atendimentos: [], planos: [], historico_fechamentos: [] };
    const collections = ["atendimentos", "planos", "historico_fechamentos"];
    
    for (const col of collections) {
        const snap = await getDocs(query(collection(db, col), where("userId", "==", uid)));
        snap.forEach(d => dados[col].push(d.data()));
    }

    const blob = new Blob([JSON.stringify(dados, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `BarberCash_Backup_${new Date().toLocaleDateString()}.json`; a.click();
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

            const importar = async (col, lista) => {
                for(const item of lista) { 
                    item.userId = uid; // Vincula ao usuário atual
                    await addDoc(collection(db, col), item); 
                }
            };

            if(dados.planos) await importar("planos", dados.planos);
            if(dados.atendimentos) await importar("atendimentos", dados.atendimentos);
            if(dados.historico_fechamentos) await importar("historico_fechamentos", dados.historico_fechamentos);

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