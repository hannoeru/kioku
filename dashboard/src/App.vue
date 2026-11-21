<script setup lang="ts">
import { useSession } from './api/queries'
import AppNav from './components/AppNav.vue'
import QueryError from './components/QueryError.vue'

const session = useSession()

function reload() {
  window.location.reload()
}
</script>

<template>
  <a class="skip-link" href="#main">Skip to content</a>
  <div class="shell">
    <AppNav v-if="session.data.value" :session="session.data.value" />
    <main id="main" class="main" tabindex="-1">
      <QueryError v-if="session.error.value" :error="session.error.value" @retry="reload" />
      <RouterView v-else-if="session.data.value" />
      <p v-else class="hint" role="status">
        Loading your session…
      </p>
    </main>
  </div>
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: minmax(13rem, 15rem) minmax(0, 1fr);
  min-height: 100dvh;
}

.main {
  padding: 2rem clamp(1rem, 3vw, 3rem) 4rem;
  min-width: 0;
}

.main:focus {
  outline: none;
}

.skip-link {
  position: absolute;
  inset-inline-start: 1rem;
  inset-block-start: -3rem;
  padding: 0.5rem 0.75rem;
  background: var(--ai);
  color: var(--paper);
  border-radius: 0.375rem;
  z-index: 10;
}

.skip-link:focus {
  inset-block-start: 1rem;
}

@media (max-width: 48rem) {
  .shell {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
