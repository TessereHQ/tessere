import { clark, NS, parseClark, sameName } from './Names';

describe('names', () => {
  it("write a name in James Clark's notation, without braces for no namespace", () => {
    expect(clark({ ns: 'urn:orders', local: 'Order' })).toBe('{urn:orders}Order');
    expect(clark({ ns: '', local: 'Order' })).toBe('Order');
  });

  it('read a name in that notation, or a local name in the namespace given', () => {
    expect(parseClark('{urn:orders}Order')).toEqual({ ns: 'urn:orders', local: 'Order' });
    expect(parseClark('{}Order')).toEqual({ ns: '', local: 'Order' });
    expect(parseClark('Order')).toEqual({ ns: '', local: 'Order' });
    expect(parseClark('Order', 'urn:orders')).toEqual({ ns: 'urn:orders', local: 'Order' });
    expect(parseClark('{urn:orders}')).toEqual({ ns: '', local: '{urn:orders}' });
  });

  it('compare names by namespace and local name', () => {
    expect(sameName({ ns: 'urn:a', local: 'x' }, { ns: 'urn:a', local: 'x' })).toBe(true);
    expect(sameName({ ns: 'urn:a', local: 'x' }, { ns: 'urn:b', local: 'x' })).toBe(false);
    expect(sameName({ ns: 'urn:a', local: 'x' }, { ns: 'urn:a', local: 'y' })).toBe(false);
  });

  it("know SOAP's namespaces", () => {
    expect([NS.soap11, NS.soap12]).toEqual([
      'http://schemas.xmlsoap.org/soap/envelope/',
      'http://www.w3.org/2003/05/soap-envelope',
    ]);
  });
});
