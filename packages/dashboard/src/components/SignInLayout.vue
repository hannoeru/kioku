<template>
  <div class="flex min-h-dvh flex-col bg-default">
    <header class="flex items-center justify-between gap-4 px-4 py-3 sm:px-6">
      <span class="flex items-baseline gap-2.5">
        <span aria-hidden="true" class="self-center text-2xl leading-none">🧠</span>
        <span class="font-semibold text-highlighted">Kioku</span>
        <span class="text-sm text-muted" lang="ja">記憶</span>
      </span>
      <UColorModeButton />
    </header>
    <main id="main" class="flex flex-1 justify-center px-4 pt-6 pb-16 sm:pt-12">
      <RouterView />
    </main>
  </div>
</template>
