<script setup lang="ts">
import { onBeforeUnmount, shallowRef } from 'vue'

const props = defineProps<{ text: string, label: string }>()

const message = shallowRef('')
const state = shallowRef<'copied' | 'failed'>()
let timer: ReturnType<typeof setTimeout> | undefined
let last = ''

async function copy() {
  let ok = true
  try {
    await navigator.clipboard.writeText(props.text)
  }
  catch {
    ok = false
  }
  clearTimeout(timer)
  let next = ok ? 'Copied' : 'Copy failed. Select the text and copy it by hand.'
  if (next === last)
    next += '\u00A0'
  last = next
  state.value = ok ? 'copied' : 'failed'
  message.value = next
  timer = setTimeout(() => {
    state.value = undefined
    message.value = ''
  }, 2500)
}

onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <span class="copy">
    <button type="button" class="btn" :data-state="state" :aria-label="props.label" @click="copy">
      {{ state === 'copied' ? 'Copied' : 'Copy' }}
    </button>
    <span class="tip" role="status">{{ message }}</span>
  </span>
</template>

<style scoped>
.copy {
  display: inline-flex;
  align-items: center;
  gap: 0.6rem;
}

.btn[data-state='copied'] {
  border-color: var(--ai);
  color: var(--ai);
}

.tip {
  font-size: 0.85rem;
  color: var(--muted);
}
</style>
