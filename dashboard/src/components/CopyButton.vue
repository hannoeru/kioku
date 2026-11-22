<script setup lang="ts">
import { onBeforeUnmount, shallowRef } from 'vue'

const props = defineProps<{ text: string, label: string }>()

const toast = useToast()
const copied = shallowRef(false)
let timer: ReturnType<typeof setTimeout> | undefined

async function copy() {
  try {
    await navigator.clipboard.writeText(props.text)
  }
  catch {
    toast.add({ title: 'Copy failed', description: 'Select the text and copy it by hand.', color: 'error', icon: 'i-pixelarticons-alert' })
    return
  }
  clearTimeout(timer)
  copied.value = true
  toast.add({ title: 'Copied', color: 'success', icon: 'i-pixelarticons-check' })
  timer = setTimeout(() => {
    copied.value = false
  }, 2500)
}

onBeforeUnmount(() => clearTimeout(timer))
</script>

<template>
  <UButton
    :label="copied ? 'Copied' : 'Copy'"
    :icon="copied ? 'i-pixelarticons-check' : 'i-pixelarticons-copy'"
    :color="copied ? 'success' : 'neutral'"
    variant="outline"
    :aria-label="props.label"
    @click="copy"
  />
</template>
