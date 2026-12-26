import { bootstrap } from '../../shared/bootstrap'
import LoginPage from './LoginPage.vue'
import { loadLoginPage } from './state'

void bootstrap(LoginPage, '#app', undefined, loadLoginPage)
