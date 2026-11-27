<script setup lang="ts">
import { useMutation } from '@tanstack/vue-query'
import { shallowRef } from 'vue'
import { useApi } from '../api/client'

const api = useApi()
const token = shallowRef('')
const signedIn = shallowRef(false)

const recover = useMutation({
  mutationFn: (value: string) => api.recover(value),
  onSuccess: () => {
    signedIn.value = true
    api.navigate('/')
  },
})
</script>

<template>
  <section class="w-full max-w-md" aria-labelledby="recover-title">
    <h1 id="recover-title" class="text-2xl font-semibold text-highlighted">
      Recovery sign-in
    </h1>
    <p class="mt-2 text-sm text-muted text-pretty">
      Use this page only when GitHub sign-in does not work. Enter the break-glass token that you keep offline.
    </p>
    <form class="mt-6 grid gap-5" aria-labelledby="recover-title" @submit.prevent="recover.mutate(token)">
      <UAlert
        v-if="recover.error.value"
        color="error"
        variant="subtle"
        icon="i-tabler-alert-circle"
        :title="recover.error.value.message"
        role="alert"
      />
      <UFormField label="Break-glass token" name="token" required>
        <UInput
          v-model="token"
          type="password"
          name="token"
          autocomplete="off"
          required
          class="w-full"
        />
      </UFormField>
      <div>
        <UButton type="submit" label="Sign in" icon="i-tabler-key" :loading="recover.isPending.value || signedIn" />
      </div>
    </form>
  </section>
</template>
