<script setup lang="ts">
import type { ConsentDecisionBody } from '../api/types'
import { useMutation, useQuery } from '@tanstack/vue-query'
import { computed, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useApi } from '../api/client'
import QueryError from '../components/QueryError.vue'
import ConsentPanel from '../components/sign-in/ConsentPanel.vue'

const api = useApi()
const route = useRoute()

const authorization = computed(() => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(route.query)) {
    for (const item of [value].flat()) {
      if (item !== null)
        params.append(key, item)
    }
  }
  return params
})

// Each load starts a new consent transaction on the server, so the page loads it once and never in the background.
const consent = useQuery({
  queryKey: computed(() => ['consent', authorization.value.toString()]),
  queryFn: () => api.consent(authorization.value),
  retry: false,
  staleTime: Infinity,
  gcTime: 0,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
})

const leaving = shallowRef(false)
function leave(url: string) {
  leaving.value = true
  api.navigate(url)
}

watch(() => consent.data.value, (data) => {
  if (data?.kind === 'redirect')
    leave(data.redirectTo)
})

const decide = useMutation({
  mutationFn: (body: ConsentDecisionBody) => api.decideConsent(body),
  onSuccess: ({ redirectTo }) => leave(redirectTo),
})

const request = computed(() => consent.data.value?.kind === 'consent'
  ? consent.data.value
  : undefined)
const pending = computed(() => decide.isPending.value || leaving.value
  ? decide.variables.value?.decision ?? 'approve'
  : undefined)

function onDecide(decision: ConsentDecisionBody['decision'], scopes: string[]) {
  if (request.value)
    decide.mutate({ handle: request.value.handle, decision, scopes })
}
</script>

<template>
  <ConsentPanel
    v-if="request"
    :request="request"
    :pending="pending"
    :error="decide.error.value"
    @decide="onDecide"
  />
  <div v-else class="w-full max-w-lg">
    <QueryError v-if="consent.error.value" :error="consent.error.value" @retry="consent.refetch()" />
    <p v-else class="text-muted" role="status">
      {{ leaving ? 'Returning to the app…' : 'Loading the request…' }}
    </p>
  </div>
</template>
