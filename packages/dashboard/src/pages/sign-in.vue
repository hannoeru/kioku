<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { signInUrl } from '../api/client'

const route = useRoute()
const signedOut = computed(() => Boolean(route.query.signed_out))
const returnTo = computed(() => {
  const value = route.query.return_to
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\'))
    return '/'

  const origin = window.location.origin
  try {
    const url = new URL(value, origin)
    if (url.origin === origin && !url.pathname.startsWith('//'))
      return value
  }
  catch {
    // A malformed path falls back to the dashboard.
  }
  return '/'
})
</script>

<template>
  <section class="w-full max-w-md" aria-labelledby="sign-in-title">
    <UIcon :name="signedOut ? 'i-tabler-logout' : 'i-tabler-login'" class="size-8 text-primary" aria-hidden="true" />
    <h1 id="sign-in-title" class="mt-3 text-2xl font-semibold text-highlighted">
      {{ signedOut ? "You're signed out" : 'Sign in to Kioku' }}
    </h1>
    <p class="mt-2 text-sm text-muted text-pretty">
      {{ signedOut ? 'Sign in again to reopen your dashboard.' : 'Use your GitHub account to open the dashboard.' }}
    </p>
    <div class="mt-6">
      <UButton :to="signInUrl(returnTo)" external label="Sign in with GitHub" icon="i-tabler-brand-github" />
    </div>
  </section>
</template>
