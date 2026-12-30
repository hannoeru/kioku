import type { ButtonProps } from '@nuxt/ui'
import { signInUrl } from '../api/client'

export function signInAgainAction(returnTo: string): ButtonProps {
  return {
    label: 'Sign in again (new tab)',
    icon: 'i-tabler-external-link',
    color: 'error',
    variant: 'outline',
    to: signInUrl(returnTo),
    target: '_blank',
  }
}
