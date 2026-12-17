#ifndef LESSON15_TOTALS_HPP
#define LESSON15_TOTALS_HPP
#ifndef TOTALS_SCALE
#error "TOTALS_SCALE must propagate from the totals target"
#endif
// 本课仅使用小整数；不是通用无溢出整数运算接口。
int scaled_total(int a, int b);
#endif
