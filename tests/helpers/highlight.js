// 描画済みの画素で、読みへの重なりと不透明画像の背景色を確認する。
export async function highlightPixels(page) {
  const png = await page.screenshot({ fullPage: true });

  return page.evaluate(async (base64) => {
    const image = new Image();

    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');

    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');

    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const pixel = (x, y) => {
      const offset = (Math.floor(y) * canvas.width + Math.floor(x)) * 4;

      return [...data.slice(offset, offset + 3)];
    };
    const colors = [
      [214, 233, 250],
      [190, 218, 243],
      [78, 124, 166],
      [114, 154, 192],
    ];
    const reading = document
      .querySelector('.kotobaYomi')
      .getBoundingClientRect();
    let readingColorPixels = 0;

    for (
      let y = Math.ceil(reading.top + scrollY);
      y < reading.bottom + scrollY;
      y++
    )
      for (
        let x = Math.ceil(reading.left + scrollX);
        x < reading.right + scrollX;
        x++
      ) {
        const actual = pixel(x, y);

        if (
          colors.some((color) =>
            color.every((value, index) => Math.abs(value - actual[index]) <= 1),
          )
        )
          readingColorPixels++;
      }

    return {
      readingColorPixels,
      images: [
        ...document.querySelectorAll('#kotobaArea > p:not(.kotobaYomi) img'),
      ].map((node) => {
        const box = node.getBoundingClientRect();
        let blackPixels = 0;

        for (
          let y = Math.ceil(box.top + scrollY);
          y < box.bottom + scrollY;
          y++
        )
          for (
            let x = Math.ceil(box.left + scrollX);
            x < box.right + scrollX;
            x++
          )
            if (pixel(x, y).every((value) => value === 0)) blackPixels++;

        return {
          background: pixel(
            box.left + scrollX + 5,
            box.top + scrollY + box.height / 2,
          ),
          edge: pixel(
            box.left + scrollX - 2,
            box.top + scrollY + box.height / 2,
          ),
          blackPixels,
        };
      }),
    };
  }, png.toString('base64'));
}
