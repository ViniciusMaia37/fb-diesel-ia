// Cria (ou recupera) um administrador no Supabase com senha provisória.
// Uso: npm run admin:create -- pessoa@empresa.com.br "Nome da Pessoa"
// A senha provisória é gerada aqui e mostrada só no terminal. A troca é exigida no primeiro login.
import { generateTempPassword, validatePassword } from '../src/auth.js';
import { authApi, rest } from '../src/supabase.js';
import { envSupabase } from './supabase-env.js';

const [emailArg, ...nomeParts] = process.argv.slice(2);
const email = String(emailArg || '').trim().toLowerCase();
const nome = nomeParts.join(' ').trim() || 'Administrador';
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Uso: npm run admin:create -- pessoa@empresa.com.br "Nome da Pessoa"');
  process.exit(1);
}
const password = process.env.ADMIN_PASSWORD || generateTempPassword();
const problem = validatePassword(password);
if (problem) {
  console.error(problem);
  process.exit(1);
}

const env = envSupabase();
const existente = (await rest(env, `profiles?email=eq.${encodeURIComponent(email)}&select=id`, { admin: true })).dados?.[0];
let id = existente?.id;
if (id) {
  await authApi(env, `/admin/users/${id}`, { method: 'PUT', admin: true, body: { password, ban_duration: 'none' } });
} else {
  const criado = await authApi(env, '/admin/users', {
    method: 'POST',
    admin: true,
    body: { email, password, email_confirm: true, user_metadata: { nome }, app_metadata: { criado_pelo_admin: true } },
  });
  id = criado.id;
}
await rest(env, `profiles?id=eq.${id}`, {
  method: 'PATCH',
  admin: true,
  body: { nome, papel: 'admin', ativo: true, deve_trocar_senha: true },
});

console.log('\n================ ACESSO DE ADMINISTRADOR ================');
console.log(`E-mail:           ${email}`);
console.log(`Senha provisória: ${password}`);
console.log(existente ? 'Usuário já existia: senha redefinida.' : 'Usuário criado.');
console.log('A troca de senha será exigida no primeiro login.');
console.log('==========================================================\n');
