import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, sendPasswordResetEmail, setPersistence, browserLocalPersistence } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";

// Configuração do Firebase do Projeto Z
const firebaseConfig = {
    apiKey: "AIzaSyCsvNMfta3Y2sQUxYHunCIyTcrrH6eT6j8",
    authDomain: "projetoz-do-vini.firebaseapp.com",
    projectId: "projetoz-do-vini",
    storageBucket: "projetoz-do-vini.firebasestorage.app",
    messagingSenderId: "183074290629",
    appId: "1:183074290629:web:1823c0f0428d2d9bc869ac"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

// Mapeamento dos elementos do index.html
const emailInput = document.getElementById('email');
const passwordInput = document.getElementById('password');
const loginForm = document.getElementById('loginForm');
const btnLogin = document.getElementById('btnLogin');
const btnReset = document.getElementById('btnReset');
const messageDiv = document.getElementById('message');

function showMessage(text, type) {
    messageDiv.className = type;
    messageDiv.innerText = text;
}

// --- FUNÇÃO DE LOGIN ---
loginForm.onsubmit = async (event) => {
    event.preventDefault();
    const email = emailInput.value;
    const password = passwordInput.value;

    if(!email || !password) {
        showMessage("Preencha todos os campos.", "error");
        return;
    }

    btnLogin.disabled = true;
    try {
        // Mantém o usuário logado mesmo se fechar a aba
        await setPersistence(auth, browserLocalPersistence);
        await signInWithEmailAndPassword(auth, email, password);
        
        showMessage("Acesso autorizado. Entrando...", "ok");
        
        // REDIRECIONAMENTO: Ajustado para o nome do seu arquivo (dash.html)
        setTimeout(() => {
            window.location.href = "dash.html";
        }, 800);

    } catch (error) {
        showMessage("E-mail ou senha não conferem.", "error");
        btnLogin.disabled = false;
        console.error(error);
    }
};

// --- FUNÇÃO DE RECUPERAR SENHA ---
btnReset.onclick = async () => {
    const email = emailInput.value;
    if(!email) return alert("Digite o email primeiro!");
    try {
        await sendPasswordResetEmail(auth, email);
        alert("Email de recuperação enviado! Verifique sua caixa de entrada.");
    } catch (error) {
        alert("Erro ao enviar recuperação.");
    }
};