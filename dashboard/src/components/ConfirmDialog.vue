<script setup lang="ts">
import { useId, useTemplateRef } from 'vue'

const props = defineProps<{ title: string, confirmLabel: string, danger?: boolean }>()
const emit = defineEmits<{ confirm: [] }>()

const id = useId()
const dialog = useTemplateRef<HTMLDialogElement>('dialog')

function open() {
  dialog.value?.showModal()
}

function onClose() {
  const element = dialog.value
  if (!element)
    return
  const choice = element.returnValue
  element.returnValue = ''
  if (choice === 'confirm')
    emit('confirm')
}

defineExpose({ open })
</script>

<template>
  <dialog ref="dialog" class="dialog" :aria-labelledby="`${id}-title`" closedby="any" @close="onClose">
    <h2 :id="`${id}-title`" class="m-0 text-lg">
      {{ props.title }}
    </h2>
    <div class="content">
      <slot />
    </div>
    <form method="dialog" class="buttons">
      <button value="cancel" class="btn" autofocus>
        Cancel
      </button>
      <button value="confirm" :class="props.danger ? 'btn-danger' : 'btn-primary'">
        {{ props.confirmLabel }}
      </button>
    </form>
  </dialog>
</template>

<style scoped>
.dialog {
  margin: auto;
  width: min(32rem, calc(100vw - 2rem));
  padding: 1.5rem;
  border: 1px solid var(--rule);
  border-radius: 0.75rem;
  background: var(--surface);
  color: var(--ink);
}

.content {
  margin-block: 0.75rem 1.25rem;
}

.buttons {
  display: flex;
  justify-content: end;
  gap: 0.75rem;
}
</style>
