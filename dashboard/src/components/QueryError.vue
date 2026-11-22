<script setup lang="ts">
import { computed } from 'vue'
import { ApiFailure } from '../api/client'

const props = defineProps<{ error: unknown }>()
const emit = defineEmits<{ retry: [] }>()

const message = computed(() => {
  if (props.error instanceof ApiFailure)
    return props.error.message
  return 'The dashboard could not reach the server. Check your connection.'
})
const canRetry = computed(() => !(props.error instanceof ApiFailure) || props.error.status >= 500 || props.error.status === 429)
</script>

<template>
  <UAlert
    color="error"
    variant="subtle"
    icon="i-pixelarticons-alert"
    :title="message"
    role="alert"
    :actions="canRetry ? [{ label: 'Try again', color: 'error', variant: 'outline', onClick: () => emit('retry') }] : []"
    orientation="horizontal"
  />
</template>
