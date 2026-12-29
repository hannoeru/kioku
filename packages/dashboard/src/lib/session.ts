import type { ButtonProps } from '@nuxt/ui'
import { signInUrl } from '../api/client'

/** A new tab keeps this page and its unsaved changes. The client loads the new CSRF token on the next save. https://github.com/hannoeru/kioku/blob/main/docs/tokens.md */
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
