/**
 * Big outlined ranking numbers 1-10 for "Top 10" rows.
 *
 *   <RankNumber rank={3} height={220} />              // just the number
 *
 *   // number + poster, with the poster sitting over the number (Netflix-style)
 *   <RankedItem rank={i + 1} posterWidth={200}>
 *     <PosterCard item={item} />                         // your existing poster, filling 100% width/height
 *   </RankedItem>
 *
 * Put the RankedItems in your existing horizontal row. Colours: pass stroke / fill to change them.
 * Works for 1 to 10 (10 is a wider two-digit number). Anything else renders nothing.
 */
const N = {
  1: { w: 52.01, h: 108, g: (<><g transform="translate(1.74 104.00) scale(0.14104 -0.14104)"><path vectorEffect="non-scaling-stroke" d="M151 0V560H16V709H328V0Z" transform="translate(0.0 0)"/></g></>) },
  2: { w: 81.37, h: 108, g: (<><g transform="translate(1.50 104.00) scale(0.13870 -0.13870)"><path vectorEffect="non-scaling-stroke" d="M22 0V97L300 380Q320 402 333.0 419.5Q346 437 351.5 452.5Q357 468 357 485Q357 523 332.5 545.0Q308 567 268 567Q230 567 199.0 545.5Q168 524 135 474L18 578Q61 648 128.0 684.5Q195 721 282 721Q359 721 415.0 693.0Q471 665 501.5 613.5Q532 562 532 492Q532 450 521.0 414.5Q510 379 486.0 344.5Q462 310 422 272L296 149H547V0Z" transform="translate(0.0 0)"/></g></>) },
  3: { w: 81.61, h: 108, g: (<><g transform="translate(2.47 102.47) scale(0.13889 -0.13889)"><path vectorEffect="non-scaling-stroke" d="M256 -11Q181 -11 118.0 14.5Q55 40 11 87L125 199Q143 173 178.5 156.5Q214 140 253 140Q286 140 311.5 151.5Q337 163 351.5 184.5Q366 206 366.0 236.0Q366 266 351.0 287.5Q336 309 308.5 320.0Q281 331 243 331Q223 331 201.5 328.5Q180 326 167 321V419L288 560H60V709H526V612L372 437Q413 433 448 413Q491 387 516.0 340.5Q541 294 541 231Q541 159 506.0 104.5Q471 50 406.5 19.5Q342 -11 256 -11Z" transform="translate(0.0 0)"/></g></>) },
  4: { w: 89.24, h: 108, g: (<><g transform="translate(1.46 104.00) scale(0.14104 -0.14104)"><path vectorEffect="non-scaling-stroke" d="M18 243 240 709H432L229 294H351V427H526V294H594V145H526V0H351V145H18Z" transform="translate(0.0 0)"/></g></>) },
  5: { w: 82.03, h: 108, g: (<><g transform="translate(2.89 102.47) scale(0.13889 -0.13889)"><path vectorEffect="non-scaling-stroke" d="M257 -11Q184 -11 117.5 14.5Q51 40 8 87L122 199Q140 173 175.5 156.5Q211 140 250 140Q285 140 310.5 152.5Q336 165 350.5 187.5Q365 210 365.0 241.0Q365 272 350.5 295.0Q336 318 309.0 331.0Q282 344 244 344Q210 344 181.5 334.5Q153 325 130 308L60 372L95 709H502V560H238L227 462Q233 464 240 465Q263 470 295 470Q376 470 430.5 437.5Q485 405 513.0 351.5Q541 298 541 234Q541 162 506.0 106.5Q471 51 407.5 20.0Q344 -11 257 -11Z" transform="translate(0.0 0)"/></g></>) },
  6: { w: 82.58, h: 108, g: (<><g transform="translate(1.08 102.47) scale(0.13889 -0.13889)"><path vectorEffect="non-scaling-stroke" d="M289 -11Q213 -11 152.5 21.5Q92 54 56.5 110.5Q21 167 21 237Q21 324 81 412L284 709H484L315 475Q316 475 317 475Q384 475 438.5 443.5Q493 412 525.5 358.5Q558 305 558 238Q558 167 522.5 111.0Q487 55 426.5 22.0Q366 -11 289 -11ZM289 140Q318 140 340.0 153.0Q362 166 374.5 189.5Q387 213 387.0 242.0Q387 271 374.5 294.5Q362 318 340.0 331.0Q318 344 289 344Q261 344 239.0 330.5Q217 317 204.5 294.0Q192 271 192.0 242.0Q192 213 204.5 189.5Q217 166 239.0 153.0Q261 140 289 140Z" transform="translate(0.0 0)"/></g></>) },
  7: { w: 78.1, h: 108, g: (<><g transform="translate(1.74 104.00) scale(0.14104 -0.14104)"><path vectorEffect="non-scaling-stroke" d="M108 0 321 560H16V709H513V611L291 0Z" transform="translate(0.0 0)"/></g></>) },
  8: { w: 78.9, h: 108, g: (<><g transform="translate(0.58 102.50) scale(0.13661 -0.13661)"><path vectorEffect="non-scaling-stroke" d="M285 -11Q206 -11 147.5 16.0Q89 43 57.0 90.0Q25 137 25 198Q25 249 44.5 290.0Q64 331 100 358Q115 369 132 377Q120 384 110 393Q82 417 67.0 452.5Q52 488 52 526Q52 583 81.5 627.0Q111 671 163.5 696.0Q216 721 285.0 721.0Q354 721 406.0 696.0Q458 671 487.5 627.0Q517 583 517 526Q517 488 502.0 452.5Q487 417 459 393Q449 384 437 377Q454 369 470 358Q505 331 524.5 290.0Q544 249 544 198Q544 137 512.0 90.0Q480 43 421.5 16.0Q363 -11 285 -11ZM285 138Q311 138 331.5 149.0Q352 160 363.5 179.5Q375 199 375.0 224.0Q375 249 363.5 268.0Q352 287 331.5 298.5Q311 310 285 310Q258 310 238.0 298.5Q218 287 206.0 268.0Q194 249 194.0 224.0Q194 199 206.0 179.5Q218 160 238.0 149.0Q258 138 285 138ZM285 437Q315 437 334.5 456.0Q354 475 354 505Q354 536 334.5 556.0Q315 576 285 576Q254 576 234.5 556.5Q215 537 215.0 507.0Q215 477 234.5 457.0Q254 437 285 437Z" transform="translate(0.0 0)"/></g></>) },
  9: { w: 82.62, h: 108, g: (<><g transform="translate(1.23 104.00) scale(0.13870 -0.13870)"><path vectorEffect="non-scaling-stroke" d="M95 0 264 234Q263 234 262 234Q195 234 140.5 265.5Q86 297 53.0 351.0Q20 405 20 472Q20 542 56.0 598.5Q92 655 153.0 688.0Q214 721 289 721Q366 721 426.5 688.0Q487 655 522.5 599.0Q558 543 558 473Q558 386 498 297L295 0ZM289 366Q318 366 340.0 379.0Q362 392 374.5 415.0Q387 438 387 467Q387 497 374.5 520.0Q362 543 340.0 556.0Q318 569 289 569Q261 569 239.0 556.0Q217 543 204.5 520.0Q192 497 192 467Q192 438 204.5 415.0Q217 392 239.0 379.0Q261 366 289 366Z" transform="translate(0.0 0)"/></g></>) },
  10: { w: 142.97, h: 108, g: (<><g transform="translate(1.81 102.50) scale(0.13661 -0.13661)"><path vectorEffect="non-scaling-stroke" d="M151 0V560H16V709H328V0Z" transform="translate(0.0 0)"/><path vectorEffect="non-scaling-stroke" d="M337 -11Q248 -11 178.0 35.5Q108 82 67.5 165.0Q27 248 27 356Q27 463 67.0 545.5Q107 628 176.5 674.5Q246 721 334 721Q424 721 494.0 674.5Q564 628 604.0 545.5Q644 463 644 354Q644 246 604.0 163.5Q564 81 494.5 35.0Q425 -11 337 -11ZM335 143Q376 143 405.0 167.5Q434 192 449.5 239.0Q465 286 465 355Q465 423 449.5 470.0Q434 517 405.0 541.5Q376 566 334 566Q295 566 266.0 542.0Q237 518 221.5 471.0Q206 424 206 356Q206 287 221.5 239.5Q237 192 266.0 167.5Q295 143 335 143Z" transform="translate(360.0 0)"/></g></>) }
};

export function RankNumber({ rank, height = 200, stroke = "rgba(255,255,255,.42)", fill = "rgba(255,255,255,.05)", strokeWidth, className, style }) {
  const d = N[rank];
  if (!d) return null;
  const sw = strokeWidth ?? Math.max(1.6, height * 0.011);
  return (
    <svg
      viewBox={`0 0 ${d.w} ${d.h}`}
      height={height}
      width={(height * d.w) / d.h}
      role="img"
      aria-label={`Number ${rank}`}
      className={className}
      style={{ display: "block", overflow: "visible", ...style }}
      fill={fill}
      stroke={stroke}
      strokeWidth={sw}
      strokeLinejoin="round"
    >
      {d.g}
    </svg>
  );
}

export function RankedItem({ rank, posterWidth = 200, aspect = 1.5, children, overlap, numberScale = 0.72, stroke, fill, strokeWidth, className, style }) {
  const d = N[rank];
  const posterHeight = posterWidth * aspect;
  const numH = posterHeight * numberScale;
  const numW = d ? (numH * d.w) / d.h : 0;
  const ov = overlap ?? (rank === 1 ? 0 : rank === 10 ? 0.1 : 0.2);
  const shift = numW * (1 - ov);
  return (
    <div className={className} style={{ position: "relative", flexShrink: 0, width: shift + posterWidth, height: posterHeight, ...style }}>
      <div style={{ position: "absolute", left: 0, bottom: 0, pointerEvents: "none" }}>
        <RankNumber rank={rank} height={numH} stroke={stroke} fill={fill} strokeWidth={strokeWidth} />
      </div>
      <div style={{ position: "absolute", left: shift, top: 0, width: posterWidth, height: posterHeight, zIndex: 1 }}>{children}</div>
    </div>
  );
}

export default RankNumber;
