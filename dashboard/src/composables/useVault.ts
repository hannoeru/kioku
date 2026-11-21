import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useSession } from '../api/queries'

export function useVault() {
  const route = useRoute()
  const session = useSession()
  return computed(() => {
    const param = route.params.vault
    return typeof param === 'string'
      ? param
      : session.data.value?.vaults[0] ?? ''
  })
}
