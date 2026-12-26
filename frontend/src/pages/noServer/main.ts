import { bootstrap } from '../../shared/bootstrap'
import { loadLoginPage } from '../login/state'
import NoServerPage from './NoServerPage.vue'

void bootstrap(NoServerPage, '#app', undefined, loadLoginPage)
