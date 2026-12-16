<script setup lang="ts">
defineProps<{ kind: 'code' | 'paper' | 'image' | 'library' }>()
</script>

<template>
  <svg aria-hidden="true" viewBox="0 0 248 200" fill="none" class="artwork">
    <defs v-if="kind === 'code'">
      <linearGradient id="chip" x2="1" y2="1">
        <stop stop-color="#86bbff" /><stop offset=".53" stop-color="#396aa9" /><stop offset="1" stop-color="#183968" />
      </linearGradient>
    </defs>
    <g v-if="kind === 'code'" transform="translate(-11 0)">
      <g v-for="i in [2,1,0]" :key="i" :transform="`translate(0 ${i*22})`">
        <g class="layer" :style="{ '--shift': `${(i-1)*7}px` }">
          <path d="M46 76v7q0 5 7 9l70 35q12 6 24 0l70-35q7-4 7-9v-7" fill="#18375e" stroke="#76aeeb" />
          <path d="M53 69q-14 7 0 14l70 35q12 6 24 0l70-35q14-7 0-14l-70-35q-12-6-24 0Z" :fill="i ? '#264d82' : 'url(#chip)'" stroke="#b7dcff" />
          <path v-if="!i" d="m121 62-25 3 5 14m68-5 5 14-25 3m6-33-40 37" stroke="white" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" />
        </g>
      </g>
    </g>
    <g v-else-if="kind === 'paper'" transform="translate(-13 0)">
      <g v-for="i in [2,1,0]" :key="i" :transform="`rotate(${12-i*15} 125 160)`">
        <g class="layer" :style="{ '--shift': `${(i-1)*8}px` }">
          <rect x="86" y="32" width="109" height="142" rx="9" :fill="['#fffef9','#ecb77c','#c97b51'][i]" stroke="#a9764d" stroke-opacity=".45" />
          <g v-if="!i" stroke-linecap="round">
            <path d="M104 56h31" stroke="#83563b" stroke-width="6" />
            <path d="M104 74h73m-73 9h49m-49 56h73m-73 9h47" stroke="#d3b99f" stroke-width="3" />
            <rect x="103" y="95" width="74" height="32" rx="4" fill="#f7e6d0" />
            <path d="m104 124 22-19 17 13 11-9 22 16h-72Z" fill="#d3895b" />
            <circle cx="162" cy="102" r="4" fill="#ebaf60" />
          </g>
        </g>
      </g>
    </g>
    <g v-else-if="kind === 'image'">
      <defs>
        <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#8d70d9"/><stop offset=".65" stop-color="#f4a4b2"/><stop offset="1" stop-color="#ffd483"/></linearGradient>
        <clipPath id="photo"><rect x="55" y="54" width="138" height="98" rx="10" /></clipPath>
      </defs>
      <rect class="layer" x="48" y="40" width="154" height="118" rx="16" fill="#9a7bd4" transform="rotate(-12 125 99)"/>
      <g transform="rotate(7 124 100)">
        <g class="layer" style="--shift:-6px">
          <rect x="47" y="46" width="154" height="116" rx="16" fill="#fffaff" stroke="#c6b8e7"/>
          <g clip-path="url(#photo)">
            <path d="M55 54h138v98H55z" fill="url(#sky)"/>
            <circle cx="148" cy="94" r="22" fill="#fff3c5"/>
            <path d="M55 119 92 82l39 38 32-18 35 23v31H55" fill="#996baf"/>
            <path d="m55 103 44 22 19-5 41-8 36-27v70H55" fill="#644395"/>
            <path d="m55 116 24-4 65 24 50-13v30H55" fill="#412e6a"/>
          </g>
        </g>
      </g>
      <path class="layer" style="--shift:-10px" d="M184 14q3 24 24 26-21 3-24 26-3-23-24-26 21-2 24-26M211 59q1 10 11 11-10 1-11 11-1-10-11-11 10-1 11-11" fill="#fff" stroke="#b692da" />
    </g>
    <g v-else>
      <defs>
        <linearGradient id="cover" x2="1" y2="1"><stop stop-color="#75c9b2"/><stop offset="1" stop-color="#147164"/></linearGradient>
      </defs>
      <g v-for="i in [2,1,0]" :key="i" :transform="`translate(0 ${i*31})`">
        <g class="layer" :style="{ '--shift': `${(i-1)*7}px` }" stroke-linejoin="round">
          <path d="M40 68v14q0 6 7 10l64 29q6 3 14 0l81-39V64" :fill="['#1a7666','#499d89','#14554e'][i]" />
          <path d="m122 104 82-39v13l-82 39q-5 2-7-3v-10" fill="#fff9e4"/>
          <path d="m43 62 82-40q6-3 12 0l69 33q7 4 0 9l-83 40q-6 3-13 0L43 73q-8-5 0-11Z" fill="url(#cover)" stroke="#b6edda" />
          <path d="m54 58 72 35" stroke="#c5f0d9" stroke-width="2" opacity=".65"/>
          <path v-if="!i" d="m112 49 40 19m-49-11 26 13" stroke="#fff4c9" stroke-linecap="round" stroke-width="5" />
          <path v-if="!i" d="m161 92 13-6v26l-7-3-6 9Z" fill="#f1ad50" />
        </g>
      </g>
    </g>
  </svg>
</template>

<style scoped>
.artwork { position:absolute; left:12%; top:3%; width:76%; height:63%; pointer-events:none }
.layer { filter:drop-shadow(0 5px 5px #16233c1f) }
@media (prefers-reduced-motion:no-preference) {
  .layer { transition:translate 280ms cubic-bezier(.2,.8,.2,1) }
  button:enabled:is(:hover,:focus-visible) .layer { translate:0 var(--shift,0px) }
}
</style>
