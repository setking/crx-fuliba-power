<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { ImageHostProvider } from '@/type'

const props = defineProps<{
  modelValue: string
  providers: readonly ImageHostProvider[]
}>()

const emit = defineEmits<{
  'update:modelValue': [id: string]
}>()

const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLElement | null>(null)
const open = ref(false)
const activeIndex = ref(0)

const selected = computed(
  () => props.providers.find(provider => provider.id === props.modelValue) ?? props.providers[0],
)
const activeProvider = computed(() => props.providers[activeIndex.value])

function openMenu(): void {
  if (open.value || props.providers.length === 0) return
  open.value = true
  const index = props.providers.findIndex(provider => provider.id === selected.value?.id)
  activeIndex.value = Math.max(0, index)
  document.addEventListener('click', onDocumentClick, true)
}

function close(): void {
  if (!open.value) return
  open.value = false
  document.removeEventListener('click', onDocumentClick, true)
}

function toggle(): void {
  open.value ? close() : openMenu()
}

function selectProvider(id: string): void {
  emit('update:modelValue', id)
  close()
  // 鼠标选中后把焦点还给触发器，键盘连续操作不中断。
  trigger.value?.focus()
}

function onDocumentClick(e: MouseEvent): void {
  const target = e.target
  if (target instanceof Node && root.value?.contains(target)) return
  close()
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    close()
    return
  }
  if (e.key === 'Tab') {
    close()
    return
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    if (!open.value) {
      openMenu()
      return
    }
    const direction = e.key === 'ArrowDown' ? 1 : -1
    activeIndex.value = (activeIndex.value + direction + props.providers.length) % props.providers.length
    return
  }
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    if (!open.value) {
      openMenu()
      return
    }
    const provider = props.providers[activeIndex.value]
    if (provider) selectProvider(provider.id)
  }
}

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick, true)
})
</script>

<template>
  <div ref="root" class="eps-select" :class="{ 'is-open': open }">
    <div
      ref="trigger"
      class="eps-select__trigger"
      role="combobox"
      tabindex="0"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-activedescendant="open && activeProvider ? `eps-provider-${activeProvider.id}` : undefined"
      aria-label="选择图床"
      @click="toggle"
      @keydown="onKeydown"
    >
      <span class="eps-select__value">{{ selected?.name ?? '请选择图床' }}</span>
      <svg class="eps-select__arrow" viewBox="0 0 1024 1024" aria-hidden="true">
        <path
          fill="currentColor"
          d="M831.872 340.864 512 652.672 192.128 340.864a30.592 30.592 0 0 0-42.752 0 29.12 29.12 0 0 0 0 41.6L489.664 714.24a32 32 0 0 0 44.672 0l340.288-331.712a29.12 29.12 0 0 0 0-41.728 30.592 30.592 0 0 0-42.752 0z"
        />
      </svg>
    </div>

    <ul v-if="open" class="eps-select__dropdown" role="listbox" aria-label="图床列表">
      <li
        v-for="(provider, index) in providers"
        :id="`eps-provider-${provider.id}`"
        :key="provider.id"
        class="eps-select__option"
        :class="{ 'is-active': index === activeIndex, 'is-selected': provider.id === selected?.id }"
        role="option"
        :aria-selected="provider.id === selected?.id"
        @mouseenter="activeIndex = index"
        @click="selectProvider(provider.id)"
      >
        {{ provider.name }}
      </li>
    </ul>
  </div>
</template>

<style scoped>
/* Element Plus 风格：32px 高、4px 圆角、1px 描边、悬停/聚焦变色、
 * 下拉 34px 选项 + 浮层阴影。颜色走 --crx-* 变量，跟随论坛 light/dark 主题。 */
.eps-select {
  position: relative;
  width: 150px;
  max-width: 45vw;
  font-size: 0.8rem;
}

.eps-select__trigger {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
  width: 100%;
  height: 32px;
  padding: 0 0.65rem;
  color: var(--crx-text);
  background: var(--crx-surface);
  border: 1px solid var(--crx-border-strong);
  border-radius: 4px;
  cursor: pointer;
  user-select: none;
  transition: border-color 150ms, box-shadow 150ms;
}

.eps-select__trigger:hover {
  border-color: var(--crx-text-subtle);
}

.eps-select__trigger:focus-visible,
.eps-select.is-open .eps-select__trigger {
  border-color: var(--crx-primary);
  outline: none;
  box-shadow: 0 0 0 2px var(--crx-focus-ring);
}

.eps-select__value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.eps-select__arrow {
  flex: none;
  width: 12px;
  height: 12px;
  color: var(--crx-text-muted);
  transition: transform 150ms;
}

.eps-select.is-open .eps-select__arrow {
  transform: rotate(180deg);
}

.eps-select__dropdown {
  box-sizing: border-box;
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 10;
  width: 100%;
  margin: 0;
  padding: 0.3rem 0;
  overflow: hidden;
  list-style: none;
  background: var(--crx-surface);
  border: 1px solid var(--crx-border);
  border-radius: 4px;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.12);
}

.eps-select__option {
  display: flex;
  align-items: center;
  min-height: 34px;
  padding: 0 0.75rem;
  overflow: hidden;
  line-height: 1.2;
  color: var(--crx-text);
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms, color 120ms;
}

.eps-select__option.is-active {
  background: var(--crx-surface-alt);
}

.eps-select__option.is-selected {
  font-weight: 600;
  color: var(--crx-primary);
}
</style>
