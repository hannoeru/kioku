import type { Ref } from 'vue'
import { watch } from 'vue'

export function useReturnFocus(open: Ref<boolean>) {
  let opener: HTMLElement | undefined

  function remember() {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body)
      opener = active
  }

  watch(open, (value) => {
    if (value)
      remember()
  }, { flush: 'sync' })

  return {
    remember,
    content: {
      onCloseAutoFocus(event: Event) {
        if (!opener?.isConnected)
          return
        event.preventDefault()
        opener.focus()
      },
    },
  }
}
