<script setup lang="ts">
import type { ButtonProps } from '@nuxt/ui'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { ApiFailure } from '../api/client'
import { signInAgainAction } from '../lib/session'

const props = defineProps<{ error: unknown }>()
const emit = defineEmits<{ retry: [] }>()

const route = useRoute()

const message = computed(() => {
  if (props.error instanceof ApiFailure)
    return props.error.message
  return 'The dashboard could not reach the server. Check your connection.'
})
const actions = computed<ButtonProps[]>(() => {
  if (!(props.error instanceof ApiFailure))
    return [{ label: 'Try again', color: 'error', variant: 'outline', onClick: () => emit('retry') }]
  if (props.error.status === 401)
    return [signInAgainAction(route.fullPath)]
  if (props.error.status >= 500 || props.error.status === 429)
    return [{ label: 'Try again', color: 'error', variant: 'outline', onClick: () => emit('retry') }]
  return []
})
</script>

<template>
  <UAlert
    color="error"
    variant="subtle"
    icon="i-pixelarticons-alert"
    :title="message"
    role="alert"
    :actions="actions"
    orientation="horizontal"
  />
</template>
