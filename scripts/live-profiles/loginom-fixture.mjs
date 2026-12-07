export function loginPage() {
  return `<!doctype html><title>Local SEC-01 fixture</title>
<form id="login">
  <label data-tid="LoginForm;Login;edtUsername"><input name="username" required></label>
  <label data-tid="LoginForm;Login;edtPassword"><input name="password" type="password" required></label>
  <button data-tid="LoginForm;Login;btnLogin">Login</button>
</form>
<button id="avatar" data-tid="MF;cntMain;tlbMainToolbar;btnAvatar" hidden>Account</button>
<button id="logout" data-tid="MF;AppMenuForm;btnLogOut" hidden>Logout</button>
<script>
  const login = document.getElementById("login"), avatar = document.getElementById("avatar"), logout = document.getElementById("logout")
  login.onsubmit = async (event) => {
    event.preventDefault()
    const input = Object.fromEntries(new FormData(login))
    const reply = await fetch("/fixture-login", { method: "POST", body: JSON.stringify(input) })
    if (!reply.ok) return
    globalThis.bg = { app: { Application: { FInstance: { FMainForm: { FMapTree: { FServerConnection: { UserName: input.username } } } } } } }
    login.reset()
    login.hidden = true
    avatar.hidden = false
  }
  avatar.onclick = () => { logout.hidden = false }
  logout.onclick = async () => {
    await fetch("/fixture-logout", { method: "POST" })
    delete globalThis.bg
    avatar.hidden = logout.hidden = true
    login.hidden = false
  }
</script>`
}
