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
  <div class="panel border-shu bg-shusoft p-4 flex flex-wrap items-center gap-3" role="alert">
    <p class="m-0 flex-1">
      {{ message }}
    </p>
    <button v-if="canRetry" type="button" class="btn" @click="emit('retry')">
      Try again
    </button>
  </div>
</template>
