<script setup lang="ts">
import { useReturnFocus } from '../composables/useReturnFocus'

const props = defineProps<{ title: string, confirmLabel: string, danger?: boolean }>()
const emit = defineEmits<{ confirm: [] }>()

const open = defineModel<boolean>('open', { required: true })
const { content } = useReturnFocus(open)

function confirm() {
  open.value = false
  emit('confirm')
}
</script>

<template>
  <UModal v-model:open="open" :title="props.title" :close="false" :content="content">
    <template #body>
      <slot />
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton label="Cancel" color="neutral" variant="outline" @click="open = false" />
        <UButton :label="props.confirmLabel" :color="props.danger ? 'error' : 'primary'" @click="confirm" />
      </div>
    </template>
  </UModal>
</template>
