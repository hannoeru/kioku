import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useSession } from '../api/queries'

// Vault pages have the vault in the path. Settings pages for one vault, such as Git sync, have it in ?vault=.
export function useVault() {
  const route = useRoute()
  const session = useSession()
  return computed(() => {
    const param = route.params.vault
    if (typeof param === 'string')
      return param
    const vaults = session.data.value?.vaults ?? []
    const query = route.query.vault
    return typeof query === 'string' && vaults.includes(query)
      ? query
      : vaults[0] ?? ''
  })
}
