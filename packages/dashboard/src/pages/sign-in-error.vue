<script setup lang="ts">
import type { SignInErrorReason } from '../api/types'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { signInUrl } from '../api/client'

const messages: Record<SignInErrorReason, string> = {
  return_to: 'The sign-in link points away from this server, so Kioku did not follow it.',
  other_browser: 'This sign-in was not started in this browser.',
  expired: 'This sign-in expired or was already used.',
  cancelled: 'GitHub sign-in was cancelled.',
  not_allowed: 'This GitHub account may not use this server.',
  failed: 'Kioku could not finish the sign-in.',
}

const route = useRoute()
const message = computed(() => {
  const reason = route.query.reason
  return typeof reason === 'string' && Object.hasOwn(messages, reason)
    ? messages[reason as SignInErrorReason]
    : messages.failed
})
</script>

<template>
  <section class="w-full max-w-md" aria-labelledby="sign-in-error-title">
    <UIcon name="i-tabler-lock-x" class="size-8 text-error" aria-hidden="true" />
    <h1 id="sign-in-error-title" class="mt-3 text-2xl font-semibold text-highlighted">
      Sign-in did not finish
    </h1>
    <p class="mt-2 text-pretty" role="alert">
      {{ message }}
    </p>
    <p class="mt-2 text-sm text-muted text-pretty">
      If an app sent you here, start the connection again in that app. To open the dashboard, sign in again.
    </p>
    <div class="mt-6">
      <UButton :to="signInUrl('/')" external label="Sign in to the dashboard" icon="i-tabler-brand-github" />
    </div>
  </section>
</template>
