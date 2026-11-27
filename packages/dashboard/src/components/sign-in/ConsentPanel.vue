<script setup lang="ts">
import type { ConsentDecisionBody, ConsentRequest, MemoryScope } from '../../api/types'
import { ref } from 'vue'
import { scopeItems } from '../../lib/scopes'

type Decision = ConsentDecisionBody['decision']

const props = defineProps<{
  request: ConsentRequest
  pending: Decision | undefined
  error: Error | null
}>()
const emit = defineEmits<{ decide: [decision: Decision, scopes: MemoryScope[]] }>()

const scopes = ref<MemoryScope[]>([...props.request.scopes])
const items = scopeItems(props.request.scopes)
</script>

<template>
  <section class="w-full max-w-lg" aria-labelledby="consent-title">
    <p class="text-sm text-muted">
      An app asks for access to your memory.
    </p>
    <h1 id="consent-title" class="mt-1 text-2xl font-semibold text-pretty break-words text-highlighted">
      Allow {{ props.request.client.name }} to use Kioku?
    </h1>
    <p v-if="props.request.client.domain" class="mt-3 flex gap-2 text-sm text-success">
      <UIcon name="i-tabler-shield-check" class="size-5 shrink-0" aria-hidden="true" />
      <span>Client domain: <strong>{{ props.request.client.domain }}</strong> (from its client ID metadata document).</span>
    </p>
    <p v-else class="mt-3 flex gap-2 text-sm text-warning">
      <UIcon name="i-tabler-shield-question" class="size-5 shrink-0" aria-hidden="true" />
      <span><strong>Not verified.</strong> This client registered itself. Its name can be anything.</span>
    </p>

    <dl class="mt-6 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 border-y border-default py-4 text-sm">
      <dt class="text-muted">
        Client ID
      </dt>
      <dd class="font-mono break-all">
        {{ props.request.client.id }}
      </dd>
      <dt class="text-muted">
        Access goes to
      </dt>
      <dd class="font-medium break-all text-highlighted">
        {{ props.request.client.redirectHost }}
      </dd>
    </dl>

    <UAlert
      v-if="props.request.client.redirectIsLoopback"
      class="mt-4"
      color="warning"
      variant="subtle"
      icon="i-tabler-alert-triangle"
      title="Access goes to an app on this computer"
      :description="`Kioku sends the access to ${props.request.client.redirectHost}. Any local program can listen there. Continue only if you started this sign-in yourself.`"
    />

    <form class="mt-6 grid gap-6" aria-labelledby="consent-title" @submit.prevent="emit('decide', 'approve', scopes)">
      <UFormField label="Access" description="Untick what this app does not need.">
        <UCheckboxGroup v-model="scopes" :items="items" />
      </UFormField>

      <UAlert v-if="props.error" color="error" variant="subtle" icon="i-tabler-alert-circle" :title="props.error.message" role="alert" />

      <div class="flex flex-wrap items-center justify-between gap-4 border-t border-default pt-4">
        <p class="text-sm text-muted">
          <template v-if="props.request.login">
            Signed in as <strong class="text-highlighted">{{ props.request.login }}</strong>.
          </template>
          <template v-else>
            After you allow, you sign in with GitHub.
          </template>
        </p>
        <div class="flex gap-2">
          <UButton
            type="button"
            color="neutral"
            variant="outline"
            label="Deny"
            :loading="props.pending === 'deny'"
            :disabled="props.pending !== undefined"
            @click="emit('decide', 'deny', [])"
          />
          <UButton
            type="submit"
            label="Allow"
            :loading="props.pending === 'approve'"
            :disabled="props.pending !== undefined"
          />
        </div>
      </div>
    </form>
  </section>
</template>
